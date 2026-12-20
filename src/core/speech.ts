/**
 * llm-novel-plugin - 人物のことばづかい（抽出・優先配分・段階的省略・診断）
 *
 * キャラクターシートの `## ことばづかい` 節と `### 相手ごとの呼び方` 表（4列目「変わるとき」含む）を
 * 構造化して読み取り、`novel_context` 向けの枠制御付き整形と `novel_status` 向けの点検を行う。
 */

import { LIMITS } from "./constants.js"
import type { ChapterUnit } from "./constants.js"
import type { CharacterIndex } from "./character-names.js"
import { resolveCharacterName } from "./character-names.js"
import type { ResolvedCharacter } from "./character-state.js"
import { sectionLabel } from "./sections.js"

/** 相手ごとの呼び方1行分 */
export interface AddressTermEntry {
  target: string
  term: string
  politeness?: string
  /** 4列目（変わるとき・使い分け条件）。無変化表記や未記入は省略する */
  note?: string
}

/** 人物のことばづかい（`## ことばづかい` から読み取る） */
export interface SpeechProfile {
  firstPerson?: string
  secondPerson?: string
  politeness?: string
  baseline?: string
  fixedStyle?: string
  catchphrases?: string
  forbiddenSpeech?: string
  dialogueSample?: string
  legacySpeechNote?: string
  addressTerms: AddressTermEntry[]
}

/** `listCharacterDocs` の返り値と互換の最小入力型 */
export interface SpeechDocInput {
  label: string
  content: string
  canon?: boolean
}

/** `characters/` と `canon/characters/` の同名重複の診断結果 */
export interface DuplicateCharacterNotice {
  name: string
  /** 実際に採用されることばづかい元のパス。両方とも未記入の場合は null */
  adoptedPath: string | null
  ignoredPath: string | null
  /** `characters/` 側に有効なことばづかいが無く `canon/characters/` へフォールバックしたか */
  fallbackToCanon: boolean
}

export interface SpeechContextParams {
  index: CharacterIndex
  relevantDocs: SpeechDocInput[]
  states: ResolvedCharacter[]
  ranks: Map<string, number>
  unit: ChapterUnit
  limit: number
  chapterText: string
  tail: string
}

const SPEECH_SECTION_HEADING = /^##\s+(?:🗣️\s*)?ことばづかい(?:[\s（(]|$)/
const TOP_OR_SECOND_HEADING = /^#{1,2}\s+\S/
const SPEECH_FIELD_LINE =
  /^\s*[-*・]\s*(?:\*\*)?(一人称|二人称|丁寧さの基本|丁寧さ|普段の喋り方|普段の話し方|固定の語尾・話し方|固定の語尾|口癖・決めフレーズ|口癖|使わない言い回し|NG口調|台詞見本|語尾・口調・口癖|語尾・口調)(?:[（(][^）)\n]*[）)])?(?:\*\*)?(?:[（(][^）)\n]*[）)])?\s*[：:]\s*(.*)$/
const ADDRESS_TABLE_HEADING = /^#{2,6}\s*相手ごとの呼び方/
const DIALOGUE_SAMPLE_HEADING = /^#{2,6}\s*台詞見本/
const HEADING_LEVEL = /^(#{1,6})\s+\S/

type SpeechFieldKey = Exclude<keyof SpeechProfile, "addressTerms">

const SPEECH_FIELD_KEYS: Record<string, SpeechFieldKey> = {
  一人称: "firstPerson",
  二人称: "secondPerson",
  丁寧さの基本: "politeness",
  丁寧さ: "politeness",
  普段の喋り方: "baseline",
  普段の話し方: "baseline",
  "固定の語尾・話し方": "fixedStyle",
  固定の語尾: "fixedStyle",
  "口癖・決めフレーズ": "catchphrases",
  口癖: "catchphrases",
  使わない言い回し: "forbiddenSpeech",
  NG口調: "forbiddenSpeech",
  台詞見本: "dialogueSample",
  "語尾・口調・口癖": "legacySpeechNote",
  "語尾・口調": "legacySpeechNote",
}

const NONE_SPEECH_VALUE = /^[(（ 「『]?(?:なし|特になし|無し|特に無し|ナシ|特にナシ)[)） 」』]?。?$/
const NOOP_ADDRESS_NOTE =
  /^(?:[(（]?[-－—―–−ー─〜~]+[)）]?|[(（「『]?(?:(?:特に|該当)?(?:なし|無し|ナシ)|そのまま|変わらず|変わらない|変化なし|変化無し|不変)[)）」』]?。?)$/

/** `## ことばづかい` 欄への確認日・出典メモ混入を検知する高精度パターン */
const SPEECH_META_NOTE_SPECS: ReadonlyArray<{ source: string; flags: string }> = [
  {
    source: String.raw`\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s*(?:書き手|筆者|作者|本人)?\s*(?:確認|照合|検証|時点)`,
    flags: "g",
  },
  { source: String.raw`(?:出どころ|出典)\s*[：:]`, flags: "g" },
  { source: String.raw`(?:書き手|筆者|作者)(?:確認|照合)`, flags: "g" },
  { source: String.raw`原作(?:セリフ|台詞|本文)?照合`, flags: "g" },
  { source: String.raw`(?:二次|非公式)?Wiki確認`, flags: "gi" },
  { source: String.raw`公式(?:プロフィール|サイト|ページ|発表|紹介|資料)(?:確認|より)`, flags: "g" },
]

function isPlaceholderValue(value: string): boolean {
  const t = value.replace(/\*\*/g, "").trim()
  return t.length === 0 || /^\[[^\]]*\]$/.test(t)
}

export function isEmptySpeechRule(value: string | undefined): boolean {
  if (!value) return true
  return NONE_SPEECH_VALUE.test(value.trim())
}

export function isNoOpAddressNote(value: string | undefined): boolean {
  if (!value) return true
  const trimmed = value.replace(/\*\*/g, "").trim()
  if (isPlaceholderValue(trimmed)) return true
  return NOOP_ADDRESS_NOTE.test(trimmed)
}

/** 実際に `novel_context` へ出力される有効なことばづかい項目が1つ以上あるか */
export function hasRenderableSpeechProfile(profile: SpeechProfile | null | undefined): profile is SpeechProfile {
  if (!profile) return false
  return Boolean(
    profile.firstPerson ||
      profile.secondPerson ||
      profile.politeness ||
      !isEmptySpeechRule(profile.baseline) ||
      !isEmptySpeechRule(profile.fixedStyle) ||
      !isEmptySpeechRule(profile.catchphrases) ||
      !isEmptySpeechRule(profile.forbiddenSpeech) ||
      !isEmptySpeechRule(profile.dialogueSample) ||
      !isEmptySpeechRule(profile.legacySpeechNote) ||
      profile.addressTerms.length > 0,
  )
}

function isClosingCodeFence(trimmed: string, fence: { char: string; len: number }): boolean {
  if (!trimmed.startsWith(fence.char.repeat(fence.len))) return false
  for (let i = fence.len; i < trimmed.length; i++) {
    if (trimmed[i] !== fence.char && !/\s/.test(trimmed[i])) return false
  }
  return true
}

function hasSpeechSectionOutsideFence(lines: string[]): boolean {
  let fence: { char: string; len: number } | null = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (fence) {
      if (isClosingCodeFence(trimmed, fence)) fence = null
      continue
    }
    const open = trimmed.match(/^(`{3,}|~{3,})/)
    if (open) {
      fence = { char: open[1][0], len: open[1].length }
      continue
    }
    if (SPEECH_SECTION_HEADING.test(trimmed)) return true
  }
  return false
}

function splitMarkdownTableCells(trimmed: string): string[] {
  return trimmed
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").replace(/\*\*/g, "").trim())
}

function isNoteHeaderColumn(header: string): boolean {
  return /(?:変わるとき|変化|条件|使い分け|備考|補足)/.test(header) && !/(?:丁寧|敬語)/.test(header)
}

function isAddressTableHeader(cells: string[]): boolean {
  const c0 = cells[0] ?? ""
  const c1 = cells[1] ?? ""
  return /(?:相手|対象|人物|名前)/.test(c0) || /(?:呼び|呼称|二人称)/.test(c1)
}

/** キャラクターシートからことばづかいを読み取る。記入された項目が無ければ null */
export function extractSpeechProfile(content: string): SpeechProfile | null {
  const profile: SpeechProfile = { addressTerms: [] }
  const sampleLines: string[] = []
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const hasSpeechSection = hasSpeechSectionOutsideFence(lines)
  let inSpeechSection = !hasSpeechSection
  let fence: { char: string; len: number } | null = null
  let inAddressSection = false
  let addressHeadingLevel = 3
  let headerSeen = false
  let completedFirstTable = false
  let awaitingSubheadingTable = false
  let sawProseAfterTable = false
  let thirdColIsNote = false
  let activeFieldKey: SpeechFieldKey | null = null
  let activeFieldIndent = 0
  let inSampleHeading = false

  const leadingIndent = (raw: string): number => raw.match(/^[ \t]*/)?.[0].length ?? 0
  const appendFieldValue = (key: SpeechFieldKey, rawItem: string) => {
    if (isPlaceholderValue(rawItem)) return
    if (key === "dialogueSample") {
      sampleLines.push(rawItem)
      return
    }
    const prev = profile[key]
    if (!prev || isEmptySpeechRule(prev)) {
      profile[key] = rawItem
    } else if (!isEmptySpeechRule(rawItem) && !prev.split(" ／ ").includes(rawItem)) {
      profile[key] = `${prev} ／ ${rawItem}`
    }
  }

  for (const line of lines) {
    const trimmed = line.trim()

    if (fence) {
      if (isClosingCodeFence(trimmed, fence)) {
        fence = null
        continue
      }
      if (inSpeechSection && inSampleHeading && trimmed.length > 0 && !trimmed.startsWith(">")) {
        const item = trimmed.replace(/^[-*・]\s*/, "").trim()
        if (!isPlaceholderValue(item)) sampleLines.push(item)
      }
      continue
    }

    const openFence = trimmed.match(/^(`{3,}|~{3,})/)
    if (openFence) {
      fence = { char: openFence[1][0], len: openFence[1].length }
      activeFieldKey = null
      continue
    }

    if (hasSpeechSection) {
      if (SPEECH_SECTION_HEADING.test(trimmed)) {
        inSpeechSection = true
        inAddressSection = false
        activeFieldKey = null
        inSampleHeading = false
        continue
      }
      if (
        inSpeechSection &&
        TOP_OR_SECOND_HEADING.test(trimmed) &&
        !ADDRESS_TABLE_HEADING.test(trimmed) &&
        !DIALOGUE_SAMPLE_HEADING.test(trimmed)
      ) {
        inSpeechSection = false
        inAddressSection = false
        activeFieldKey = null
        inSampleHeading = false
        continue
      }
      if (!inSpeechSection) continue
    }

    if (activeFieldKey !== null) {
      if (trimmed.length === 0) continue
      if (/^#/.test(trimmed) || trimmed.startsWith("|") || SPEECH_FIELD_LINE.test(line)) {
        activeFieldKey = null
      } else if (leadingIndent(line) > activeFieldIndent) {
        if (!trimmed.startsWith(">")) {
          const item = trimmed.replace(/^[-*・]\s*/, "").trim()
          appendFieldValue(activeFieldKey, item)
        }
        continue
      } else {
        activeFieldKey = null
      }
    }

    if (inSampleHeading) {
      if (/^#/.test(trimmed)) {
        inSampleHeading = false
      } else {
        if (trimmed.length > 0 && !trimmed.startsWith(">")) {
          const item = trimmed.replace(/^[-*・]\s*/, "").trim()
          if (!isPlaceholderValue(item)) sampleLines.push(item)
        }
        continue
      }
    }

    const field = line.match(SPEECH_FIELD_LINE)
    if (field) {
      inAddressSection = false
      const key = SPEECH_FIELD_KEYS[field[1]]
      const value = field[2].trim()
      if (key) {
        activeFieldKey = key
        activeFieldIndent = leadingIndent(line)
        appendFieldValue(key, value)
      }
      continue
    }

    if (DIALOGUE_SAMPLE_HEADING.test(trimmed)) {
      inSampleHeading = true
      inAddressSection = false
      continue
    }

    if (ADDRESS_TABLE_HEADING.test(trimmed)) {
      inAddressSection = true
      addressHeadingLevel = trimmed.match(HEADING_LEVEL)?.[1].length ?? 3
      headerSeen = false
      completedFirstTable = false
      awaitingSubheadingTable = false
      sawProseAfterTable = false
      thirdColIsNote = false
      continue
    }
    if (!inAddressSection) continue
    const headingMatch = trimmed.match(HEADING_LEVEL)
    if (headingMatch) {
      // 「#### ファデュイ」のような下位見出しで複数表に分けた場合は次の表として読み続ける
      if (headingMatch[1].length <= addressHeadingLevel) {
        inAddressSection = false
      } else {
        headerSeen = false
        awaitingSubheadingTable = true
        sawProseAfterTable = false
        thirdColIsNote = false
      }
      continue
    }
    if (!trimmed.startsWith("|")) {
      if (headerSeen) {
        headerSeen = false
        completedFirstTable = true
        awaitingSubheadingTable = false
        thirdColIsNote = false
      }
      if (completedFirstTable && !awaitingSubheadingTable && trimmed.length > 0 && !trimmed.startsWith(">")) {
        sawProseAfterTable = true
      }
      continue
    }
    const cells = splitMarkdownTableCells(trimmed)
    if (!headerSeen) {
      // 1つ目の表の後に下位見出し無しで別の表が現れた場合、自由文を挟んでいたり呼び方表のヘッダでなければ無関係な表とみなして終了する
      if (completedFirstTable && !awaitingSubheadingTable && (sawProseAfterTable || !isAddressTableHeader(cells))) {
        inAddressSection = false
        continue
      }
      headerSeen = true
      awaitingSubheadingTable = false
      // 「| 相手 | 呼び方 | 変わるとき |」のような3列（丁寧さ省略）表も誤認しない
      thirdColIsNote = cells.length === 3 && isNoteHeaderColumn(cells[2] ?? "")
      continue
    }
    if (cells.every((c) => /^:?-+:?$/.test(c) || c === "")) continue
    const [target = "", term = "", col3 = "", col4 = ""] = cells
    const politeness = thirdColIsNote ? "" : col3
    const note = thirdColIsNote ? col3 : col4
    if (isPlaceholderValue(target) || isPlaceholderValue(term)) continue
    const entry: AddressTermEntry = { target, term }
    if (!isPlaceholderValue(politeness)) entry.politeness = politeness
    if (!isNoOpAddressNote(note)) entry.note = note
    profile.addressTerms.push(entry)
  }

  if (sampleLines.length > 0) profile.dialogueSample = sampleLines.join("\n")
  const filled =
    profile.firstPerson !== undefined ||
    profile.secondPerson !== undefined ||
    profile.politeness !== undefined ||
    profile.baseline !== undefined ||
    profile.fixedStyle !== undefined ||
    profile.catchphrases !== undefined ||
    profile.forbiddenSpeech !== undefined ||
    profile.dialogueSample !== undefined ||
    profile.legacySpeechNote !== undefined ||
    profile.addressTerms.length > 0
  return filled ? profile : null
}

/**
 * `## 👤 登場人物` 掲載用に、すでに `## 🗣️ ことばづかい` 側へ抽出された定型項目を除いた本文を返す。
 *
 * `state.json` で一人称・丁寧さ・呼び方が更新されたあとや、`characters/` 側で原作キャラの口調を
 * 上書きしたあとに、`## 👤 登場人物` 側にシート元の旧 `## ことばづかい` がそのまま残って
 * LLM に矛盾した指示が二重に渡るのを防ぐ。定型外の自由記述行が節内にある場合のみ補足として残す。
 */
export function stripExtractedSpeechSection(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n")
  const lines = normalized.split("\n")
  if (!hasSpeechSectionOutsideFence(lines)) return content

  const leadingIndent = (raw: string): number => raw.match(/^[ \t]*/)?.[0].length ?? 0
  const out: string[] = []
  let leftoverSpeechLines: string[] = []
  let inSpeechSection = false
  let fence: { char: string; len: number } | null = null
  let fenceLines: string[] = []
  let fenceInSample = false
  let inAddressSection = false
  let addressHeadingLevel = 3
  let headerSeen = false
  let completedFirstTable = false
  let awaitingSubheadingTable = false
  let sawProseAfterTable = false
  let inFieldBullet = false
  let fieldBulletIndent = 0
  let inSampleHeading = false

  const flushLeftovers = () => {
    if (leftoverSpeechLines.length > 0) {
      if (out.length > 0 && out[out.length - 1].trim() !== "") out.push("")
      out.push("## ことばづかい（補足）", ...leftoverSpeechLines, "")
      leftoverSpeechLines = []
    }
  }

  for (const line of lines) {
    const trimmed = line.trim()

    if (fence) {
      fenceLines.push(line)
      if (isClosingCodeFence(trimmed, fence)) {
        if (!inSpeechSection) {
          out.push(...fenceLines)
        } else if (!fenceInSample) {
          leftoverSpeechLines.push(...fenceLines)
        }
        fence = null
        fenceLines = []
        fenceInSample = false
      }
      continue
    }

    const openFence = trimmed.match(/^(`{3,}|~{3,})/)
    if (openFence) {
      fence = { char: openFence[1][0], len: openFence[1].length }
      fenceLines = [line]
      fenceInSample = inSpeechSection && inSampleHeading
      inFieldBullet = false
      continue
    }

    if (SPEECH_SECTION_HEADING.test(trimmed)) {
      flushLeftovers()
      inSpeechSection = true
      inAddressSection = false
      inFieldBullet = false
      inSampleHeading = false
      continue
    }

    if (
      inSpeechSection &&
      TOP_OR_SECOND_HEADING.test(trimmed) &&
      !ADDRESS_TABLE_HEADING.test(trimmed) &&
      !DIALOGUE_SAMPLE_HEADING.test(trimmed)
    ) {
      flushLeftovers()
      inSpeechSection = false
      inAddressSection = false
      inFieldBullet = false
      inSampleHeading = false
      out.push(line)
      continue
    }

    if (!inSpeechSection) {
      out.push(line)
      continue
    }

    if (inFieldBullet) {
      if (trimmed.length === 0) continue
      if (/^#/.test(trimmed) || trimmed.startsWith("|") || SPEECH_FIELD_LINE.test(line)) {
        inFieldBullet = false
      } else if (leadingIndent(line) > fieldBulletIndent) {
        continue
      } else {
        inFieldBullet = false
      }
    }

    if (inSampleHeading) {
      if (/^#/.test(trimmed)) {
        inSampleHeading = false
      } else {
        continue
      }
    }

    if (trimmed.length === 0 || trimmed.startsWith(">")) continue

    const field = line.match(SPEECH_FIELD_LINE)
    if (field) {
      inAddressSection = false
      if (SPEECH_FIELD_KEYS[field[1]]) {
        inFieldBullet = true
        fieldBulletIndent = leadingIndent(line)
      }
      continue
    }

    if (DIALOGUE_SAMPLE_HEADING.test(trimmed)) {
      inSampleHeading = true
      inAddressSection = false
      continue
    }

    if (ADDRESS_TABLE_HEADING.test(trimmed)) {
      inAddressSection = true
      addressHeadingLevel = trimmed.match(HEADING_LEVEL)?.[1].length ?? 3
      headerSeen = false
      completedFirstTable = false
      awaitingSubheadingTable = false
      sawProseAfterTable = false
      continue
    }

    if (inAddressSection) {
      const headingMatch = trimmed.match(HEADING_LEVEL)
      if (headingMatch) {
        if (headingMatch[1].length <= addressHeadingLevel) {
          inAddressSection = false
        } else {
          headerSeen = false
          awaitingSubheadingTable = true
          sawProseAfterTable = false
          continue
        }
      } else if (!trimmed.startsWith("|")) {
        if (headerSeen) {
          headerSeen = false
          completedFirstTable = true
          awaitingSubheadingTable = false
        }
        if (completedFirstTable && !awaitingSubheadingTable) {
          sawProseAfterTable = true
        }
        leftoverSpeechLines.push(line)
        continue
      } else {
        const cells = splitMarkdownTableCells(trimmed)
        if (!headerSeen) {
          if (completedFirstTable && !awaitingSubheadingTable && (sawProseAfterTable || !isAddressTableHeader(cells))) {
            inAddressSection = false
            leftoverSpeechLines.push(line)
            continue
          }
          headerSeen = true
          awaitingSubheadingTable = false
        }
        continue
      }
    }

    leftoverSpeechLines.push(line)
  }

  if (fence && fenceLines.length > 0) {
    if (!inSpeechSection) out.push(...fenceLines)
    else if (!fenceInSample) leftoverSpeechLines.push(...fenceLines)
  }
  flushLeftovers()

  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + (normalized.endsWith("\n") ? "\n" : "")
}

/** `characters/` と `canon/characters/` に同名シートが重複している人物を検出する */
export function findDuplicateCharacterDocs(docs: SpeechDocInput[]): DuplicateCharacterNotice[] {
  const byName = new Map<string, { nonCanon?: SpeechDocInput; canon?: SpeechDocInput }>()
  for (const doc of docs) {
    const name = doc.label.trim()
    const bucket = byName.get(name) ?? {}
    if (doc.canon) {
      if (!bucket.canon) bucket.canon = doc
    } else {
      if (!bucket.nonCanon) bucket.nonCanon = doc
    }
    byName.set(name, bucket)
  }

  const out: DuplicateCharacterNotice[] = []
  for (const [name, pair] of [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0], "ja"))) {
    if (!pair.nonCanon || !pair.canon) continue
    const hasNonCanonSpeech = hasRenderableSpeechProfile(extractSpeechProfile(pair.nonCanon.content))
    const hasCanonSpeech = hasRenderableSpeechProfile(extractSpeechProfile(pair.canon.content))
    if (hasNonCanonSpeech) {
      out.push({
        name,
        adoptedPath: `characters/${name}.md`,
        ignoredPath: `canon/characters/${name}.md`,
        fallbackToCanon: false,
      })
    } else if (hasCanonSpeech) {
      out.push({
        name,
        adoptedPath: `canon/characters/${name}.md`,
        ignoredPath: `characters/${name}.md`,
        fallbackToCanon: true,
      })
    } else {
      out.push({
        name,
        adoptedPath: null,
        ignoredPath: null,
        fallbackToCanon: false,
      })
    }
  }
  return out
}

/** `novel_status` / `novel_context` 共通の同名重複メッセージ */
export function formatDuplicateCharacterWarning(dup: DuplicateCharacterNotice): string {
  const usage =
    dup.adoptedPath === null
      ? "ことばづかいは両方とも未記入"
      : `ことばづかいは ${dup.adoptedPath} を使用${dup.fallbackToCanon ? "（characters/ 側が未記入のためフォールバック）" : ""}`
  return (
    `人物シートの重複: 「${dup.name}」が characters/${dup.name}.md と canon/characters/${dup.name}.md の両方にあります` +
    `（${usage}。原作キャラは canon/characters/${dup.name}.md に1本化し、差分は「この作品での違い」へ集約することを推奨します）`
  )
}

function hasTrailingParentheticalNote(term: string): boolean {
  const t = term.trim()
  if (!t.endsWith("）") && !t.endsWith(")")) return false
  let quote: "」" | "』" | null = null
  let depth = 0
  let lastTopOpen = -1
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "「") quote = "」"
    else if (ch === "『") quote = "』"
    else if (ch === "（" || ch === "(") {
      if (depth === 0) lastTopOpen = i
      depth++
    } else if (ch === "）" || ch === ")") {
      if (depth > 0) depth--
    }
  }
  return quote === null && depth === 0 && lastTopOpen > 0
}

/**
 * シートの呼び方表と state.json の addressTerms 差分を統合し、相手ごとの実効表記（丁寧さ引き継ぎ反映済み）を返す。
 * 複数の参照時点が混在する回で時点間の呼び方差分を抽出する際に使用する。
 */
export function resolveEffectiveAddressTerms(
  profile: SpeechProfile | null,
  state: ResolvedCharacter | undefined,
  index: CharacterIndex,
): Map<string, string> {
  const rows: Array<{ target: string; term: string; politeness?: string }> = (profile?.addressTerms ?? []).map((r) => {
    const res = resolveCharacterName(index, r.target)
    return {
      target: res.kind === "resolved" ? res.name : r.target.trim(),
      term: r.term,
      politeness: r.politeness,
    }
  })

  for (const [rawKey, term] of Object.entries(state?.addressTerms ?? {})) {
    const res = resolveCharacterName(index, rawKey)
    const target = res.kind === "resolved" ? res.name : rawKey.trim()
    const matchedIndices = rows.map((r, idx) => (r.target === target ? idx : -1)).filter((idx) => idx >= 0)
    if (matchedIndices.length === 0) {
      rows.push({ target, term })
    } else {
      const primary = rows[matchedIndices[0]]
      const changedTerm = matchedIndices.some((idx) => rows[idx].term !== term)
      if (changedTerm || matchedIndices.length > 1) {
        primary.term = term
        if (hasTrailingParentheticalNote(term)) primary.politeness = undefined
        for (let k = matchedIndices.length - 1; k >= 1; k--) {
          rows.splice(matchedIndices[k], 1)
        }
      }
    }
  }

  const out = new Map<string, string>()
  for (const r of rows) {
    out.set(r.target, r.politeness ? `${r.term}（${r.politeness}）` : r.term)
  }
  return out
}

interface SpeechRowModel {
  target: string
  term: string
  politeness?: string
  note?: string
  mark: string
  appearing: boolean
}

interface SpeechEntryModel {
  name: string
  rank: number
  headerLine?: string
  baseline?: string
  fixedStyle?: string
  catchphrases?: string
  forbiddenSpeech?: string
  dialogueSample?: string
  legacySpeechNote?: string
  rows: SpeechRowModel[]
}

const charCount = (text: string): number => [...text].length

function truncateCharsLocal(text: string, maxChars: number): [string, boolean] {
  const chars = [...text]
  if (chars.length <= maxChars) return [text, false]
  return [chars.slice(0, Math.max(0, maxChars)).join(""), true]
}

function fairAllocateLocal(sizes: number[], limit: number): number[] {
  const alloc = sizes.map(() => 0)
  if (limit <= 0) return alloc

  let remaining = limit
  let pending = sizes.map((_, i) => i).filter((i) => sizes[i] > 0)

  while (pending.length > 0 && remaining > 0) {
    const share = Math.floor(remaining / pending.length)
    if (share < 1) break
    const satisfied = pending.filter((i) => sizes[i] <= share)
    if (satisfied.length === 0) {
      for (const i of pending) {
        alloc[i] = share
        remaining -= share
      }
      pending = []
      break
    }
    for (const i of satisfied) {
      alloc[i] = sizes[i]
      remaining -= sizes[i]
    }
    const done = new Set(satisfied)
    pending = pending.filter((i) => !done.has(i))
  }

  for (const i of pending) {
    if (remaining <= 0) break
    const give = Math.min(remaining, sizes[i] - alloc[i])
    alloc[i] += give
    remaining -= give
  }

  return alloc
}

function formatDialogueSample(sample: string): string {
  if (sample.includes("\n")) {
    const indented = sample
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n")
    return `台詞見本（語気とリズムのみ参照・文言の使い回し禁止）:\n${indented}`
  }
  return `台詞見本（語気とリズムのみ参照・文言の使い回し禁止）: ${sample}`
}

function formatAddressRow(r: SpeechRowModel): string {
  const base = `  - ${r.target} → ${r.term}${r.politeness ? `（${r.politeness}）` : ""}${r.mark}`
  if (!r.note) return base
  const hasExplicitLabel = /^(?:変わるとき|変化条件|条件|使い分け)\s*[：:]/.test(r.note)
  return `${base}［${hasExplicitLabel ? "" : "変わるとき: "}${r.note}］`
}

function hasEntryContent(entry: SpeechEntryModel): boolean {
  return Boolean(
    entry.headerLine ||
      entry.baseline ||
      entry.fixedStyle ||
      entry.catchphrases ||
      entry.forbiddenSpeech ||
      entry.dialogueSample ||
      entry.legacySpeechNote ||
      entry.rows.length > 0,
  )
}

function renderEntryContent(entry: SpeechEntryModel): string {
  const parts: string[] = []
  if (entry.headerLine) parts.push(entry.headerLine)
  if (entry.baseline) parts.push(entry.baseline)
  if (entry.fixedStyle) parts.push(entry.fixedStyle)
  if (entry.catchphrases) parts.push(entry.catchphrases)
  if (entry.forbiddenSpeech) parts.push(entry.forbiddenSpeech)
  if (entry.dialogueSample) parts.push(entry.dialogueSample)
  if (entry.legacySpeechNote) parts.push(entry.legacySpeechNote)
  for (const r of entry.rows) parts.push(formatAddressRow(r))
  return parts.join("\n")
}

function formatSingleEntryPrefix(name: string, content: string): string {
  return `**${name}**${content.startsWith("  - ") ? "\n" : " — "}`
}

function renderEntryBody(entry: SpeechEntryModel, singleEntry: boolean): string {
  const content = renderEntryContent(entry)
  if (!singleEntry) return content
  return `${formatSingleEntryPrefix(entry.name, content)}${content}`
}

function extractTargetTokens(rawTarget: string): string[] {
  return rawTarget
    .split(/[（()）、\uFF0C,・／/]+/)
    .map((t) => t.trim().replace(/(?:など|等)$/, "").trim())
    .filter((t) => t.length > 0)
}

function isTargetAppearing(
  resolvedTarget: string,
  rawTarget: string,
  index: CharacterIndex,
  ranks: Map<string, number>,
  chapterText: string,
  tail: string,
): boolean {
  if (ranks.has(resolvedTarget)) return true
  // シート未登録の相手名の本文部分一致は普通名詞との誤一致（「空」→「空気」「夜空」等）を防ぐため2文字以上に限る
  // （1文字の主要人物はシート登録または state 記録により上の ranks で解決される）
  const checkMention = (name: string) =>
    charCount(name) >= 2 && (chapterText.includes(name) || tail.includes(name))

  const matchesIndexOrText = (token: string): boolean => {
    const resolved = resolveCharacterName(index, token)
    if (resolved.kind === "resolved" && ranks.has(resolved.name)) return true
    if (resolved.kind === "ambiguous" && resolved.candidates.some((c) => ranks.has(c))) return true
    return checkMention(token)
  }

  if (matchesIndexOrText(rawTarget)) return true
  if (rawTarget !== resolvedTarget && checkMention(resolvedTarget)) return true

  for (const token of extractTargetTokens(rawTarget)) {
    if (matchesIndexOrText(token)) return true
  }
  return false
}

function buildEntryModel(
  name: string,
  profile: SpeechProfile,
  state: ResolvedCharacter | undefined,
  index: CharacterIndex,
  ranks: Map<string, number>,
  unit: ChapterUnit,
  chapterText: string,
  tail: string,
): SpeechEntryModel | null {
  const changed = (field: string) => {
    const at = state?.changedAt[field]
    return at ? `（${sectionLabel(at, unit)}で変更）` : "（記録で変更）"
  }

  const fields: string[] = []
  const firstPerson = state?.firstPerson ?? profile.firstPerson
  if (firstPerson) {
    const mark = state?.firstPerson && state.firstPerson !== profile.firstPerson ? changed("firstPerson") : ""
    fields.push(`一人称: ${firstPerson}${mark}`)
  }
  if (profile.secondPerson) fields.push(`二人称: ${profile.secondPerson}`)
  const politeness = state?.politeness ?? profile.politeness
  if (politeness) {
    const mark = state?.politeness && state.politeness !== profile.politeness ? changed("politeness") : ""
    fields.push(`丁寧さ: ${politeness}${mark}`)
  }

  const baselineVal = state?.baseline ?? profile.baseline
  const baseline = !isEmptySpeechRule(baselineVal)
    ? `普段の喋り方: ${baselineVal}${state?.baseline && state.baseline !== profile.baseline ? changed("baseline") : ""}`
    : undefined
  const fixedStyle = !isEmptySpeechRule(profile.fixedStyle)
    ? `固定の語尾・話し方（常時維持）: ${profile.fixedStyle}`
    : undefined
  const catchphrases = !isEmptySpeechRule(profile.catchphrases)
    ? `口癖・決めフレーズ（場面限定・連発禁止）: ${profile.catchphrases}`
    : undefined
  const forbiddenSpeech = !isEmptySpeechRule(profile.forbiddenSpeech)
    ? `使わない言い回し（NG口調）: ${profile.forbiddenSpeech}`
    : undefined
  const dialogueSample = !isEmptySpeechRule(profile.dialogueSample)
    ? formatDialogueSample(profile.dialogueSample!)
    : undefined
  const legacySpeechNote = !isEmptySpeechRule(profile.legacySpeechNote)
    ? `口調・口癖（旧形式）: ${profile.legacySpeechNote}`
    : undefined

  const rows: SpeechRowModel[] = profile.addressTerms.map((r) => {
    const target = resolveCharacterName(index, r.target)
    const resolvedName = target.kind === "resolved" ? target.name : r.target
    return {
      target: resolvedName,
      term: r.term,
      politeness: r.politeness,
      note: r.note,
      mark: "",
      appearing: isTargetAppearing(resolvedName, r.target, index, ranks, chapterText, tail),
    }
  })

  for (const [rawKey, term] of Object.entries(state?.addressTerms ?? {})) {
    const resolvedKey = resolveCharacterName(index, rawKey)
    const target = resolvedKey.kind === "resolved" ? resolvedKey.name : rawKey
    const changedKey = state?.changedAt[`addressTerms.${target}`]
      ? `addressTerms.${target}`
      : `addressTerms.${rawKey}`
    const matchedIndices = rows.map((r, idx) => (r.target === target ? idx : -1)).filter((idx) => idx >= 0)
    if (matchedIndices.length === 0) {
      rows.push({
        target,
        term,
        mark: changed(changedKey),
        appearing: isTargetAppearing(target, rawKey, index, ranks, chapterText, tail),
      })
    } else {
      const primary = rows[matchedIndices[0]]
      const changedTerm = matchedIndices.some((idx) => rows[idx].term !== term)
      if (changedTerm || matchedIndices.length > 1) {
        primary.term = term
        if (hasTrailingParentheticalNote(term)) primary.politeness = undefined
        if (changedTerm) {
          // state.json で呼び方を上書きしたら、シート側の旧「変わるとき」補足は自動で非表示にする
          primary.note = undefined
          primary.mark = changed(changedKey)
        }
        // 同一人物へ解決される複数行がシートにあった場合、state 上書き後は1行に統合して食い違いを防ぐ
        for (let k = matchedIndices.length - 1; k >= 1; k--) {
          rows.splice(matchedIndices[k], 1)
        }
      }
    }
  }

  // 当話・直前話に現れる相手を先頭に並べ、同じ区分内ではシートの記載順を保つ
  const appearingRows = rows.filter((r) => r.appearing)
  const nonAppearingRows = rows.filter((r) => !r.appearing)
  const orderedRows = [...appearingRows, ...nonAppearingRows]

  if (
    fields.length === 0 &&
    !baseline &&
    !fixedStyle &&
    !catchphrases &&
    !forbiddenSpeech &&
    !dialogueSample &&
    !legacySpeechNote &&
    orderedRows.length === 0
  ) {
    return null
  }

  return {
    name,
    rank: ranks.get(name) ?? 4,
    headerLine: fields.length > 0 ? fields.join(" ／ ") : undefined,
    baseline,
    fixedStyle,
    catchphrases,
    forbiddenSpeech,
    dialogueSample,
    legacySpeechNote,
    rows: orderedRows,
  }
}

/**
 * `## 🗣️ ことばづかい` の本文を組み立てる。
 *
 * - 同名シートが `characters/` と `canon/characters/` にある場合、`characters/` 側に有効なことばづかいがあれば優先し、
 *   未記入なら `canon/characters/` 側へフォールバックする。
 * - 呼び方行は当話・直前話に出る相手を先頭に並べ、枠超過時は低優先項目から段階的に省略する:
 *   1. 非登場相手の呼び方 → 2. 4列目補足 → 3. 台詞見本 → 4. 口癖 → 5. 順位別の末尾省略
 */
export function renderSpeechContext(params: SpeechContextParams): string {
  const { index, relevantDocs, states, ranks, unit, limit, chapterText, tail } = params

  const docsByName = new Map<string, { nonCanon?: SpeechDocInput; canon?: SpeechDocInput }>()
  for (const doc of relevantDocs) {
    const name = doc.label.trim()
    const bucket = docsByName.get(name) ?? {}
    if (doc.canon) {
      if (!bucket.canon) bucket.canon = doc
    } else {
      if (!bucket.nonCanon) bucket.nonCanon = doc
    }
    docsByName.set(name, bucket)
  }

  const models: SpeechEntryModel[] = []
  for (const [name, pair] of docsByName.entries()) {
    const nonCanonRaw = pair.nonCanon ? extractSpeechProfile(pair.nonCanon.content) : null
    const canonRaw = pair.canon ? extractSpeechProfile(pair.canon.content) : null
    const profile = hasRenderableSpeechProfile(nonCanonRaw)
      ? nonCanonRaw
      : hasRenderableSpeechProfile(canonRaw)
        ? canonRaw
        : { addressTerms: [] }
    const state = states.find((s) => s.name === name)
    const model = buildEntryModel(name, profile, state, index, ranks, unit, chapterText, tail)
    if (model) models.push(model)
  }

  for (const state of states) {
    if (
      !state.firstPerson &&
      !state.politeness &&
      !state.baseline &&
      Object.keys(state.addressTerms).length === 0
    ) {
      continue
    }
    if (resolveCharacterName(index, state.name).kind !== "unknown") continue
    if (!ranks.has(state.name)) continue
    if (docsByName.has(state.name)) continue
    const model = buildEntryModel(state.name, { addressTerms: [] }, state, index, ranks, unit, chapterText, tail)
    if (model) models.push(model)
  }

  if (models.length === 0) return ""
  models.sort((a, b) => a.rank - b.rank)

  const activeModels = () => models.filter(hasEntryContent)
  const currentBodies = () => {
    const active = activeModels()
    const isSingle = active.length === 1
    return active.map((m) => renderEntryBody(m, isSingle))
  }
  const totalBodyChars = () => currentBodies().reduce((sum, b) => sum + charCount(b), 0)

  const trimmedCategories: string[] = []
  const markTrimmed = (label: string) => {
    if (!trimmedCategories.includes(label)) trimmedCategories.push(label)
  }

  // Pass 1: 非登場相手の呼び方を下位ランクの人物から1行ずつ削る
  if (totalBodyChars() > limit) {
    for (let i = models.length - 1; i >= 0 && totalBodyChars() > limit; i--) {
      const m = models[i]
      for (let j = m.rows.length - 1; j >= 0 && totalBodyChars() > limit; j--) {
        if (!m.rows[j].appearing) {
          m.rows.splice(j, 1)
          markTrimmed("非登場相手の呼び方")
        }
      }
    }
  }

  // Pass 2: 呼び方表の4列目補足（［…］）を下位ランク・末尾行から削る
  if (totalBodyChars() > limit) {
    for (let i = models.length - 1; i >= 0 && totalBodyChars() > limit; i--) {
      const m = models[i]
      for (let j = m.rows.length - 1; j >= 0 && totalBodyChars() > limit; j--) {
        if (m.rows[j].note) {
          m.rows[j].note = undefined
          markTrimmed("呼び方の4列目補足")
        }
      }
    }
  }

  // Pass 3: 台詞見本を下位ランクの人物から削る
  if (totalBodyChars() > limit) {
    for (let i = models.length - 1; i >= 0 && totalBodyChars() > limit; i--) {
      if (models[i].dialogueSample) {
        models[i].dialogueSample = undefined
        markTrimmed("台詞見本")
      }
    }
  }

  // Pass 4: 口癖・決めフレーズを下位ランクの人物から削る
  if (totalBodyChars() > limit) {
    for (let i = models.length - 1; i >= 0 && totalBodyChars() > limit; i--) {
      if (models[i].catchphrases) {
        models[i].catchphrases = undefined
        markTrimmed("口癖")
      }
    }
  }

  const surviving = activeModels()
  const trimFooter =
    trimmedCategories.length > 0
      ? `\n…（枠に収めるため低優先項目を一部省略: ${trimmedCategories.join("、")}。全文は各キャラシートを参照／limits.speech で枠を広げられます）`
      : ""

  if (surviving.length === 0) {
    const names = models.map((m) => m.name).join("、")
    return `…（${names}のことばづかいは枠に収めるため低優先項目を省略: ${trimmedCategories.join("、")}。全文は各キャラシートを参照／limits.speech で枠を広げられます）`
  }

  const singleEntry = surviving.length === 1
  const bodies = surviving.map((m) => renderEntryBody(m, singleEntry))
  const sizes = bodies.map(charCount)
  const label = (i: number) => (singleEntry ? "" : `### ${surviving[i].name}\n`)

  if (sizes.reduce((a, b) => a + b, 0) <= limit) {
    return surviving.map((_, i) => label(i) + bodies[i]).join("\n\n") + trimFooter
  }

  // Pass 5: なお枠を超える場合は、順位帯ごとの均等配分で末尾を切る（人物名見出し・太字プレフィックスは壊さない）
  const pureContents = surviving.map((m) => renderEntryContent(m))
  const contentSizes = pureContents.map(charCount)
  const prefixCost = singleEntry ? charCount(formatSingleEntryPrefix(surviving[0].name, pureContents[0])) : 0
  const effectiveBudget = Math.max(0, limit - prefixCost)

  const alloc = contentSizes.map(() => 0)
  let remaining = effectiveBudget
  for (const tier of [...new Set(surviving.map((m) => m.rank))]) {
    const indices = surviving.map((m, i) => (m.rank === tier ? i : -1)).filter((i) => i >= 0)
    const shares = fairAllocateLocal(
      indices.map((i) => contentSizes[i]),
      remaining,
    )
    indices.forEach((i, k) => {
      alloc[i] = shares[k]
      remaining -= shares[k]
    })
  }

  const out: string[] = []
  for (let i = 0; i < surviving.length; i++) {
    if (alloc[i] <= 0) {
      const heading = singleEntry ? `**${surviving[i].name}** — ` : `### ${surviving[i].name}\n`
      out.push(`${heading}…（文字数の枠が足りず省略。全文はファイルを直接参照してください）`)
      continue
    }
    const [body, truncated] = truncateCharsLocal(pureContents[i], alloc[i])
    const prefix = singleEntry ? formatSingleEntryPrefix(surviving[i].name, pureContents[i]) : label(i)
    out.push(prefix + body + (truncated ? "\n…（以下省略。全文は該当ファイルを直接参照してください）" : ""))
  }
  return out.join("\n\n") + trimFooter
}

/** 1キャラ分のことばづかい出力文字数を見積もる（多人数回での枠配分基準と一致させる） */
export function measureSpeechProfileChars(name: string, profile: SpeechProfile): number {
  const model = buildEntryModel(name, profile, undefined, [], new Map(), "話", "", "")
  if (!model) return 0
  return charCount(renderEntryContent(model))
}

function collectSpeechMetaNoteHits(profile: SpeechProfile): string[] {
  const texts: string[] = []
  for (const v of [
    profile.firstPerson,
    profile.secondPerson,
    profile.politeness,
    profile.baseline,
    profile.fixedStyle,
    profile.catchphrases,
    profile.forbiddenSpeech,
    profile.dialogueSample,
    profile.legacySpeechNote,
  ]) {
    if (v) texts.push(v)
  }
  for (const row of profile.addressTerms) {
    texts.push(row.target)
    texts.push(row.term)
    if (row.politeness) texts.push(row.politeness)
    if (row.note) texts.push(row.note)
  }

  const hits: string[] = []
  for (const text of texts) {
    for (const spec of SPEECH_META_NOTE_SPECS) {
      const re = new RegExp(spec.source, spec.flags)
      for (const m of text.matchAll(re)) {
        const hit = m[0].trim()
        if (hit && !hits.includes(hit)) hits.push(hit)
      }
    }
  }
  return hits
}

/**
 * `novel_status` 用のキャラクターシート・ことばづかい診断（4項目）:
 * 1. `characters/` と `canon/characters/` の同名重複
 * 2. `canon/characters/` 内の「台詞見本」混入
 * 3. `## ことばづかい` 内の確認日・出典メモ混入
 * 4. 1キャラあたりのことばづかい肥大化
 */
export function diagnoseCharacterSpeechDocs(docs: SpeechDocInput[], speechLimit: number): string[] {
  const issues: string[] = []

  // 1. 同名重複
  for (const dup of findDuplicateCharacterDocs(docs)) {
    issues.push(formatDuplicateCharacterWarning(dup))
  }

  const effectiveLimit =
    typeof speechLimit === "number" && Number.isFinite(speechLimit) && speechLimit >= 1
      ? Math.floor(speechLimit)
      : LIMITS.speech
  const sizeWarnThreshold = Math.max(300, Math.floor(effectiveLimit / 3))

  for (const doc of docs) {
    const name = doc.label.trim()
    const relPath = `${doc.canon ? "canon/characters" : "characters"}/${name}.md`
    const profile = extractSpeechProfile(doc.content)
    if (!profile) continue

    // 2. canon/characters/ 内の台詞見本混入
    if (doc.canon && !isEmptySpeechRule(profile.dialogueSample)) {
      issues.push(
        `${relPath}: 原作キャラの資料に「台詞見本」があります。原作台詞の写しを避けるため、台詞見本欄は置かず口調の特徴として記述してください`,
      )
    }

    // 3. ## ことばづかい 内の確認日・出典メモ混入
    const metaHits = collectSpeechMetaNoteHits(profile)
    if (metaHits.length > 0) {
      const sample = metaHits.slice(0, 3).join("、")
      issues.push(
        `${relPath}: 「## ことばづかい」に確認日・出典メモが含まれています（${sample}）。執筆資料の枠を圧迫するため、末尾の「## 確認・出典メモ」など別節へ移すことを推奨します`,
      )
    }

    // 4. 1キャラあたりのことばづかい肥大化
    const chars = measureSpeechProfileChars(name, profile)
    if (chars > sizeWarnThreshold) {
      issues.push(
        `${relPath}: 「## ことばづかい」が長めです（約${chars}文字／全体枠 ${effectiveLimit}文字）。多人数回で低優先項目が省略されやすいため、要点を絞るか limits.speech の調整を検討してください`,
      )
    }
  }

  return issues
}
