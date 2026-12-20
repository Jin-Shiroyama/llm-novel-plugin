/**
 * llm-novel-plugin - 参照時点（本編現在・初期・既出節スナップショット・別時間軸）の解析と継承解決
 *
 * 話・節のプロット（短編は outline-brief.md）およびシーンの `- **参照時点**：...` を読み取り、
 * シーン → 話・節 → 既定（現在）の順に継承解決して、関係性・ことばづかい・人物状態を一括で該当時点に揃える。
 */

import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { ChapterUnit } from "./constants.js"
import {
  getNovelDir,
  isShortForm,
  parseChapterNumber,
  safeReadFile,
  sceneChapterNumber,
} from "./utils.js"
import type { NovelConfig } from "./utils.js"
import {
  compareSections,
  parseSectionLabel,
  sectionFromFileName,
  sectionKey,
  sectionLabel,
} from "./sections.js"
import type { ManuscriptSection } from "./sections.js"
import { isUnspecifiedName, readNameField } from "./name-fields.js"
import {
  lastRecordedBefore,
  statesBefore,
  statesThrough,
  timelineFileOf,
} from "./character-state.js"
import type { CharacterStateFile, ResolvedCharacter } from "./character-state.js"

/** profiles.md の「時期」列の既定値 */
export const INITIAL_PERIOD = "初期"

export type ResolvedTimepoint =
  | { kind: "current" }
  | { kind: "initial" }
  | { kind: "section"; target: ManuscriptSection; inclusive: boolean }
  | { kind: "timeline"; period: string }

export type TimepointChoice =
  | { kind: "unspecified" }
  | { kind: "invalid" }
  | ResolvedTimepoint

export interface TimepointGroup {
  key: string
  label: string
  timepoint: ResolvedTimepoint
  scopes: string[]
  isCurrent: boolean
}

export interface TimepointContext {
  /** 明示指定が1つでもあったか（または複数時点・警告があるか） */
  hasExplicitSetting: boolean
  views: Array<{ scope: string; choice: TimepointChoice }>
  groups: TimepointGroup[]
  warnings: string[]
}

const RESERVED_CURRENT_WORDS = new Set(["現在", "本編"])
const RESERVED_INVALID_WORDS = new Set(["なし", "（なし）", "(なし)", "-", "main", "default"])

const undecorateValue = (raw: string): string =>
  raw.trim().replace(/^\*\*([\s\S]*)\*\*$/, "$1").replace(/^`([\s\S]*)`$/, "$1").trim()

/** 行番号を保ったままコードフェンスとその内部を除く */
export function outsideCodeFenceLines(content: string): string[] {
  let fence: { char: string; length: number } | null = null
  return content.split(/\r?\n/).map((line) => {
    const marker = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/)
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = null
      }
      return ""
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length }
      return ""
    }
    return line
  })
}

/**
 * 単独の節表記（「第3話」「プロローグ」「幕間（第3話のあと）」「エピローグ」）を厳密一致で読む。
 * 節を指定しようとして形が壊れている場合（「第0話」「幕間」単独など）は "malformed" を返す。
 */
function parseExactSection(text: string): ManuscriptSection | "malformed" | null {
  const t = text.trim()
  if (!t) return null

  if (t === "プロローグ") return { kind: "prologue" }
  if (t === "エピローグ") return { kind: "epilogue" }

  const chapterMatch = t.match(/^第\s*([-−ー]?\s*[0-9０-９〇零一二三四五六七八九十百千]+)\s*[章話]$/)
  if (chapterMatch) {
    const rawNum = chapterMatch[1].replace(/\s+/g, "")
    if (/^[-−ー]/.test(rawNum)) return "malformed"
    const n = parseChapterNumber(rawNum)
    return n !== null && n >= 1 ? { kind: "chapter", chapter: n } : "malformed"
  }
  if (/^第\s*\S*\s*[章話]$/.test(t)) return "malformed"

  if (/^幕間(?:$|[\s　（(])/.test(t)) {
    const interludeExact = t.match(
      /^幕間\s*[（(]\s*第\s*([0-9０-９〇零一二三四五六七八九十百千]+)\s*[章話]のあと\s*(?:[・･]\s*([0-9０-９]+)\s*)?[）)]$/,
    )
    if (!interludeExact) return "malformed"
    const parsed = parseSectionLabel(t, parseChapterNumber)
    return parsed && parsed.kind === "interlude" ? parsed : "malformed"
  }

  return null
}

/**
 * 節ベースの時点指定を解析する。
 * - 「第3話」「第3話時点」「第3話終了時点」「第3話の終わり」「幕間（第3話のあと）」→ inclusive: true（終了時点）
 * - 「第3話の前」「第3話開始時点」「プロローグの前」→ inclusive: false（開始時点）
 * 節表記ではない一般の時期名（「3年前」「中学時代」「入学時点」「大戦の前」など）は null を返す。
 */
export function parseSectionTimepoint(
  raw: string,
): { kind: "section"; target: ManuscriptSection; inclusive: boolean } | { kind: "malformed" } | null {
  const t = undecorateValue(raw)
  if (!t) return null

  const exact = parseExactSection(t)
  if (exact !== null && exact !== "malformed") {
    return { kind: "section", target: exact, inclusive: true }
  }

  const beforeMatch = t.match(/^(.*?)(?:の前|の開始時点|開始時点|の始まり)$/)
  if (beforeMatch) {
    const sub = parseExactSection(beforeMatch[1])
    if (sub === "malformed") return { kind: "malformed" }
    if (sub !== null) return { kind: "section", target: sub, inclusive: false }
  }

  const afterMatch = t.match(/^(.*?)(?:の終わり|の終了時点|終了時点|時点)$/)
  if (afterMatch) {
    const sub = parseExactSection(afterMatch[1])
    if (sub === "malformed") return { kind: "malformed" }
    if (sub !== null) return { kind: "section", target: sub, inclusive: true }
  }

  if (exact === "malformed") return { kind: "malformed" }
  return null
}

/**
 * profiles.md の「時期」列の値を検証する。
 * 問題がなければ null、予約語や節ラベルと衝突する場合は理由メッセージを返す。
 */
export function validateProfilePeriodName(raw: string): string | null {
  const t = undecorateValue(raw)
  if (!t || t === INITIAL_PERIOD) return null
  if (RESERVED_CURRENT_WORDS.has(t) || RESERVED_INVALID_WORDS.has(t)) {
    return `時期「${t}」は予約語のため使えません（初期設定は「初期」、過去編などは「3年前」「中学時代」のように具体的な時期名を指定してください）`
  }
  if (parseSectionTimepoint(t) !== null) {
    return `時期「${t}」は話・節の時点指定と紛らわしいため使えません（具体的な時期名を指定してください）`
  }
  return null
}

/**
 * state.json の timeline 名（novel_update の "timeline" キーおよび timelines のキー）を検証する。
 * 問題がなければ null、使えない名前の場合は理由メッセージを返す。
 */
export function validateStateTimelineName(raw: string): string | null {
  const t = raw.trim()
  if (!t) return "timeline を空白だけにすることはできません"
  if (t === INITIAL_PERIOD) {
    return `timeline に「${INITIAL_PERIOD}」は指定できません（「${INITIAL_PERIOD}」は profiles.md の初期設定を指します。本編の記録は timeline を省略し、過去編アークは「3年前」などの時期名を指定してください）`
  }
  if (RESERVED_CURRENT_WORDS.has(t) || t === "main" || t === "default") {
    return `timeline に「${t}」は指定できません。本編の記録では timeline を省略してください（state.json の sections に記録されます）`
  }
  if (RESERVED_INVALID_WORDS.has(t)) {
    return `timeline に「${t}」は指定できません（本編は timeline を省略し、過去編アークは具体的な時期名を指定してください）`
  }
  if (parseSectionTimepoint(t) !== null) {
    return `timeline に話・節の指定「${t}」は使えません（既出話の記録を書き直す場合は timeline を省略して対象の chapterNumber / section を指定してください。別時間軸の過去編アークなら「3年前」などの時期名を指定します）`
  }
  return null
}

/** 節スナップショットが当話 current に対して未執筆（当話終了時点または未来）を指しているか */
export function isFutureSectionTimepoint(
  tp: { target: ManuscriptSection; inclusive: boolean },
  current: ManuscriptSection,
): boolean {
  const cmp = compareSections(tp.target, current)
  return tp.inclusive ? cmp >= 0 : cmp > 0
}

export function timepointKey(tp: ResolvedTimepoint): string {
  switch (tp.kind) {
    case "current":
      return "current"
    case "initial":
      return "initial"
    case "section":
      return `section:${sectionKey(tp.target)}:${tp.inclusive ? "through" : "before"}`
    case "timeline":
      return `timeline:${tp.period}`
  }
}

export function timepointLabel(tp: ResolvedTimepoint, unit: ChapterUnit): string {
  switch (tp.kind) {
    case "current":
      return "現在（本編）"
    case "initial":
      return "初期（本編開始前）"
    case "section":
      return tp.inclusive
        ? `${sectionLabel(tp.target, unit)}の終わり時点`
        : `${sectionLabel(tp.target, unit)}の開始時点`
    case "timeline":
      return tp.period
  }
}

export function parseTimepointValue(
  rawValue: string,
  source: string,
  warnings: string[],
): TimepointChoice {
  const value = undecorateValue(rawValue)
  if (!value || isUnspecifiedName(value)) return { kind: "unspecified" }
  if (RESERVED_CURRENT_WORDS.has(value)) return { kind: "current" }
  if (value === INITIAL_PERIOD) return { kind: "initial" }
  if (RESERVED_INVALID_WORDS.has(value)) {
    warnings.push(
      `${source}: 参照時点に「${value}」は使えません。本編現在に戻す場合は「現在」（既定を継承する場合は項目を省略）、開始前なら「初期」、既出時点なら「第3話」「第3話の前」、過去編なら時期名（例：3年前）を指定してください`,
    )
    return { kind: "invalid" }
  }
  const sectionTp = parseSectionTimepoint(value)
  if (sectionTp?.kind === "malformed") {
    warnings.push(
      `${source}: 参照時点「${value}」を話・節として解釈できません（「第3話」「第3話の前」「プロローグ」「幕間（第3話のあと）」の形で指定してください）`,
    )
    return { kind: "invalid" }
  }
  if (sectionTp?.kind === "section") {
    return sectionTp
  }
  return { kind: "timeline", period: value }
}

export function parseTimepointFieldInBlock(
  content: string,
  source: string,
  lineOffset = 0,
): { choice: TimepointChoice; warnings: string[]; line?: number } {
  let choice: TimepointChoice = { kind: "unspecified" }
  let seen = false
  let foundLine: number | undefined
  const warnings: string[] = []
  outsideCodeFenceLines(content).forEach((line, i) => {
    const field = readNameField(line)
    if (!field || field.label !== "参照時点") return
    const lineNo = lineOffset + i + 1
    const at = `${source}:${lineNo}`
    if (seen) {
      choice = { kind: "invalid" }
      warnings.push(`${at}: 同じ範囲に参照時点が複数指定されています`)
    } else {
      choice = parseTimepointValue(field.value, at, warnings)
      foundLine = lineNo
    }
    seen = true
  })
  return { choice, warnings, line: foundLine }
}

function validateResolvedTimepoint(
  choice: TimepointChoice,
  at: string,
  currentSection: ManuscriptSection | null,
  knownPeriods: ReadonlySet<string>,
  unit: ChapterUnit,
  warnings: string[],
): ResolvedTimepoint | null {
  if (choice.kind === "unspecified" || choice.kind === "invalid") return null
  if (choice.kind === "section" && currentSection && isFutureSectionTimepoint(choice, currentSection)) {
    warnings.push(
      `${at}: 参照時点「${timepointLabel(choice, unit)}」は${sectionLabel(currentSection, unit)}の執筆時点以降を指しています。より前の話・節（または「${sectionLabel(currentSection, unit)}の前」「初期」）を指定してください`,
    )
    return null
  }
  if (choice.kind === "timeline" && !knownPeriods.has(choice.period)) {
    warnings.push(
      `${at}: 参照時点「${choice.period}」に対応する時期が characters/profiles.md の「## 関係性一覧」（時期列）にも characters/state.json の timelines にも見つかりません`,
    )
  }
  return choice
}

export function resolveTimepointContext(args: {
  currentSection: ManuscriptSection
  outline: string
  label: string
  scenes: Array<{ id: string; raw: string }>
  sceneId?: string
  knownPeriods: ReadonlySet<string>
  unit: ChapterUnit
}): TimepointContext {
  const warnings: string[] = []
  const chapterParsed = parseTimepointFieldInBlock(args.outline, `${args.label}のプロット`)
  warnings.push(...chapterParsed.warnings)

  const inherit = (lower: TimepointChoice, upper: TimepointChoice): TimepointChoice =>
    lower.kind === "unspecified" ? upper : lower

  const defaultChoice: TimepointChoice = { kind: "current" }
  const chapterChoice = inherit(chapterParsed.choice, defaultChoice)
  const selectedScenes = args.sceneId ? args.scenes.filter((s) => s.id === args.sceneId) : args.scenes

  const views: Array<{ scope: string; choice: TimepointChoice }> = []
  let hasExplicitSetting = chapterParsed.choice.kind !== "unspecified"

  if (selectedScenes.length > 0) {
    for (const scene of selectedScenes) {
      const sceneParsed = parseTimepointFieldInBlock(scene.raw, `シーン ${scene.id}`)
      warnings.push(...sceneParsed.warnings)
      if (sceneParsed.choice.kind !== "unspecified") hasExplicitSetting = true
      views.push({ scope: `シーン ${scene.id}`, choice: inherit(sceneParsed.choice, chapterChoice) })
    }
  } else if (args.sceneId) {
    views.push({ scope: `シーン ${args.sceneId}`, choice: chapterChoice })
  } else {
    views.push({ scope: args.label, choice: chapterChoice })
  }

  const groupMap = new Map<string, TimepointGroup>()
  for (const v of views) {
    const validated = validateResolvedTimepoint(
      v.choice,
      v.scope,
      args.currentSection,
      args.knownPeriods,
      args.unit,
      warnings,
    )
    const effective: ResolvedTimepoint = validated ?? { kind: "current" }
    const key = timepointKey(effective)
    const existing = groupMap.get(key)
    if (existing) {
      existing.scopes.push(v.scope)
    } else {
      groupMap.set(key, {
        key,
        label: timepointLabel(effective, args.unit),
        timepoint: effective,
        scopes: [v.scope],
        isCurrent: effective.kind === "current",
      })
    }
  }

  if (groupMap.size === 0) {
    const current: ResolvedTimepoint = { kind: "current" }
    groupMap.set("current", {
      key: "current",
      label: timepointLabel(current, args.unit),
      timepoint: current,
      scopes: [args.label],
      isCurrent: true,
    })
  }

  return {
    hasExplicitSetting,
    views,
    groups: [...groupMap.values()],
    warnings,
  }
}

/** 指定した参照時点におけるベース時期（profiles.md 側）と差分適用済みの人物状態を返す */
export function resolveStatesForTimepoint(
  normalizedFile: CharacterStateFile | null,
  timepoint: ResolvedTimepoint,
  currentSection: ManuscriptSection,
  unit: ChapterUnit,
): {
  basePeriod: string
  states: ResolvedCharacter[]
  asOfLabel: string
} {
  switch (timepoint.kind) {
    case "current": {
      const mainFile = normalizedFile ? timelineFileOf(normalizedFile) : null
      const states = mainFile ? statesBefore(mainFile, currentSection) : []
      const asOf = mainFile ? lastRecordedBefore(mainFile, currentSection) : null
      return {
        basePeriod: INITIAL_PERIOD,
        states,
        asOfLabel: asOf ? `${sectionLabel(asOf, unit)}の終わり時点` : "記録より",
      }
    }
    case "initial":
      return {
        basePeriod: INITIAL_PERIOD,
        states: [],
        asOfLabel: "初期（本編開始前）",
      }
    case "section": {
      const mainFile = normalizedFile ? timelineFileOf(normalizedFile) : null
      const states = mainFile
        ? timepoint.inclusive
          ? statesThrough(mainFile, timepoint.target)
          : statesBefore(mainFile, timepoint.target)
        : []
      return {
        basePeriod: INITIAL_PERIOD,
        states,
        asOfLabel: timepointLabel(timepoint, unit),
      }
    }
    case "timeline": {
      const tlFile = normalizedFile ? timelineFileOf(normalizedFile, timepoint.period) : null
      const states = tlFile ? statesBefore(tlFile, currentSection) : []
      const asOf = tlFile ? lastRecordedBefore(tlFile, currentSection) : null
      return {
        basePeriod: timepoint.period,
        states,
        asOfLabel: asOf
          ? `時間軸「${timepoint.period}」・${sectionLabel(asOf, unit)}の終わり時点`
          : `時間軸「${timepoint.period}」`,
      }
    }
  }
}

/** 過去時点や別時間軸を参照しているときの記録更新ガード案内 */
export function describeTimepointGuidance(groups: TimepointGroup[], unit: ChapterUnit): string[] {
  const notes: string[] = []
  const snapshots = groups.filter((g) => g.timepoint.kind === "initial" || g.timepoint.kind === "section")
  if (snapshots.length > 0) {
    const labels = snapshots.map((g) => `「${g.label}」`).join("・")
    notes.push(
      `過去時点（${labels}）を参照しています。回想内の当時の関係や状態で本編現在の state.json を上書きしないでください（本編現在の人物に心境変化や気づきが生じた場合のみ本編側へ記録します）。`,
    )
  }
  const timelines = groups.filter((g) => g.timepoint.kind === "timeline")
  for (const g of timelines) {
    if (g.timepoint.kind !== "timeline") continue
    notes.push(
      `別時間軸「${g.timepoint.period}」を参照しています。この時間軸の中で起きた関係・状態・呼び方の変化を記録する場合は、novel_update(character-state) の JSON に "timeline": "${g.timepoint.period}" を付けてください（本編現在の記録と分離されます）。`,
    )
  }
  void unit
  return notes
}

function outlineHeadingToSection(line: string): ManuscriptSection | null {
  const chapterHeader = line.match(/^##\s+第\s*([0-9０-９〇零一二三四五六七八九十百千]+)\s*[章話]/)
  if (chapterHeader) {
    const num = parseChapterNumber(chapterHeader[1])
    return num === null ? null : { kind: "chapter", chapter: num }
  }
  const m = line.match(/^##\s+(.*)$/)
  return m ? parseSectionLabel(m[1], parseChapterNumber) : null
}

/**
 * novel_status 用のプロット・シーン全体にわたる参照時点指定の事前点検。
 * 分割ファイルと統合ファイルの両方を点検する。
 */
export async function validateTimepointReferences(
  projectDir: string,
  config: NovelConfig | null,
  knownPeriods: ReadonlySet<string>,
  unit: ChapterUnit,
): Promise<string[]> {
  const warnings: string[] = []
  const root = getNovelDir(projectDir)
  const paths = ["outline-detailed.md", "scenes.md", ...(isShortForm(config) ? ["outline-brief.md"] : [])]
  for (const dir of ["outline", "scenes"]) {
    try {
      for (const name of (await readdir(join(root, dir))).filter((n) => n.endsWith(".md")).sort()) {
        paths.push(`${dir}/${name}`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        warnings.push(`${dir}/: 参照時点の指定を読み込めません`)
      }
    }
  }

  for (const relPath of paths) {
    const content = await safeReadFile(join(root, relPath))
    if (content === null) continue
    const lines = outsideCodeFenceLines(content)

    if (relPath === "outline-brief.md") {
      const parsed = parseTimepointFieldInBlock(lines.join("\n"), relPath, 0)
      warnings.push(...parsed.warnings)
      const at = parsed.line ? `${relPath}:${parsed.line}` : relPath
      validateResolvedTimepoint(parsed.choice, at, { kind: "chapter", chapter: 1 }, knownPeriods, unit, warnings)
      continue
    }

    const isScenes = relPath.startsWith("scenes")
    const fileSection =
      relPath.startsWith("outline/") ? sectionFromFileName(relPath.slice("outline/".length)) : null
    const fileSceneChapter =
      relPath.startsWith("scenes/") ? sectionFromFileName(relPath.slice("scenes/".length)) : null

    const boundary = isScenes ? /^###\s+(?:(?:シーン|場面|Scene)\s*)?\d/ : /^##\s/
    let from = 0
    for (let to = 1; to <= lines.length; to++) {
      if (to < lines.length && !boundary.test(lines[to])) continue
      const slice = lines.slice(from, to)
      const parsed = parseTimepointFieldInBlock(slice.join("\n"), relPath, from)
      warnings.push(...parsed.warnings)

      if (parsed.choice.kind !== "unspecified" && parsed.choice.kind !== "invalid") {
        let blockSection: ManuscriptSection | null = null
        const headerLine = slice[0]?.trim() ?? ""
        if (isScenes) {
          const sm = headerLine.match(/^###\s+(?:(?:シーン|場面|Scene)\s*)?(\d+(?:\.\d+)?)/)
          const ch = sm ? sceneChapterNumber(sm[1]) : null
          blockSection = ch !== null ? { kind: "chapter", chapter: ch } : fileSceneChapter
        } else {
          blockSection = outlineHeadingToSection(headerLine) ?? fileSection
        }
        const at = parsed.line ? `${relPath}:${parsed.line}` : relPath
        validateResolvedTimepoint(parsed.choice, at, blockSection, knownPeriods, unit, warnings)
      }
      from = to
    }
  }

  return warnings
}
