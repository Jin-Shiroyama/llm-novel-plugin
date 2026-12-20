/**
 * llm-novel-plugin - キャラクターの関係性（構造化抽出・診断・状態差分マージ・段階的省略）
 *
 * `.novel/characters/profiles.md` の `## 関係性一覧` 表（複合主キー: 主体・相手・時期、有向エッジのみ）を
 * 構造化して読み取り、参照時点に応じた `.novel/characters/state.json` の `relationships` 差分と統合して
 * `novel_context` の「🔗 キャラクターの関係性」へ枠制御付きで出力する。
 */

import type { ChapterUnit } from "./constants.js"
import type { CharacterIndex } from "./character-names.js"
import { resolveCharacterName } from "./character-names.js"
import { parseNameList } from "./name-fields.js"
import type { ResolvedCharacter } from "./character-state.js"
import { sectionLabel } from "./sections.js"
import type { ManuscriptSection } from "./sections.js"
import { INITIAL_PERIOD, validateProfilePeriodName } from "./timepoint.js"
import { truncateChars } from "./utils.js"

/** profiles.md の `## 関係性一覧` から読み取った 1 行分の有向レコード */
export interface ProfileRelationshipEntry {
  subject: string
  target: string
  period: string
  relation: string
  interaction?: string
  line: number
}

export interface RelationshipDocIssue {
  line: number
  message: string
}

export interface ExtractedRelationshipsProfile {
  hasSection: boolean
  entries: ProfileRelationshipEntry[]
  /** テーブル内で定義されている有効な時期一覧（既定の「初期」を含む） */
  periods: string[]
  issues: RelationshipDocIssue[]
}

/** 初期設定と state.json の差分を統合したあとの有向エッジ */
export interface ResolvedRelationshipEdge {
  subject: string
  target: string
  relation: string
  interaction?: string
  updatedAt?: ManuscriptSection
}

export interface RenderRelationshipsParams {
  edges: ResolvedRelationshipEdge[]
  index: CharacterIndex
  ranks: Map<string, number>
  limit: number
  unit: ChapterUnit
  chapterText: string
  tail: string
}

const RELATIONSHIPS_SECTION_HEADING = /^##\s+(?:🔗\s*)?関係性一覧(?:[\s（(]|$)/
const TOP_OR_SECOND_HEADING = /^#{1,2}\s+\S/
const DASH_ONLY_VALUE = /^[(（]?[-－—―–−ー─〜~]+[)）]?$/
const NONE_INTERACTION_VALUE =
  /^[(（ 「『]?(?:(?:特に|該当)?(?:なし|無し|ナシ)|ー|-)[)） 」』]?。?$/

function isClosingCodeFence(trimmed: string, fence: { char: string; len: number }): boolean {
  if (!trimmed.startsWith(fence.char.repeat(fence.len))) return false
  for (let i = fence.len; i < trimmed.length; i++) {
    if (trimmed[i] !== fence.char && !/\s/.test(trimmed[i])) return false
  }
  return true
}

function isPlaceholderCell(value: string): boolean {
  const t = value.replace(/\*\*/g, "").trim()
  return t.length === 0 || /^\[[^\]]*\]$/.test(t)
}

function splitMarkdownTableCells(trimmed: string): string[] {
  return trimmed
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").replace(/\*\*/g, "").trim())
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.some((c) => c.length > 0) && cells.every((c) => /^:?-{1,}:?$/.test(c) || c === "")
}

interface ColumnMapping {
  subjectIdx: number
  targetIdx: number
  periodIdx: number
  relationIdx: number
  interactionIdx: number
}

function resolveColumnMapping(headers: string[]): ColumnMapping | null {
  let subjectIdx = -1
  let targetIdx = -1
  let periodIdx = -1
  let relationIdx = -1
  let interactionIdx = -1

  headers.forEach((raw, idx) => {
    const h = raw.trim()
    if (subjectIdx < 0 && /^(?:主体|人物|主|from)$/i.test(h)) subjectIdx = idx
    else if (targetIdx < 0 && /^(?:相手|対象|相手人物|to)$/i.test(h)) targetIdx = idx
    else if (periodIdx < 0 && /^(?:時期|時点|時間軸|フェーズ|period)$/i.test(h)) periodIdx = idx
    else if (relationIdx < 0 && /^(?:関係・距離感|関係性|関係|距離感|間柄|relation)$/i.test(h)) relationIdx = idx
    else if (interactionIdx < 0 && /^(?:接し方・掛け合い|掛け合い・力学|接し方|掛け合い|力学|interaction)$/i.test(h)) {
      interactionIdx = idx
    }
  })

  if (subjectIdx < 0 || targetIdx < 0 || relationIdx < 0) return null
  return { subjectIdx, targetIdx, periodIdx, relationIdx, interactionIdx }
}

/**
 * `characters/profiles.md` から `## 関係性一覧` を構造化して読み取る。
 * 複合主キー `(subject, target, period)` の重複・未登録名・曖昧名・自己参照・予約時期名も診断する。
 */
export function extractRelationshipsProfile(
  content: string,
  index: CharacterIndex,
): ExtractedRelationshipsProfile {
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const issues: RelationshipDocIssue[] = []
  const entryMap = new Map<string, ProfileRelationshipEntry>()
  const periods = new Set<string>([INITIAL_PERIOD])

  let hasSection = false
  let inSection = false
  let fence: { char: string; len: number } | null = null
  let currentMapping: ColumnMapping | null = null
  let awaitingTableHeader = true
  let invalidCurrentTable = false

  const resolveEndpoint = (raw: string, role: "主体" | "相手", lineNo: number): string | null => {
    const parsed = parseNameList(raw)
    if (parsed.issues.length > 0) {
      for (const msg of parsed.issues) {
        issues.push({ line: lineNo, message: `関係性一覧の${role}: ${msg}` })
      }
      return null
    }
    if (parsed.names.length > 1) {
      issues.push({
        line: lineNo,
        message: `関係性一覧の${role}「${raw.trim()}」に複数の人物が指定されています。有向レコードとして1人ずつ別の行に分けてください`,
      })
      return null
    }
    const candidate = parsed.names[0] ?? raw.trim()
    const resolved = resolveCharacterName(index, candidate)
    if (resolved.kind === "ambiguous") {
      issues.push({
        line: lineNo,
        message: `関係性一覧の${role}「${candidate}」を一人に確定できません（候補: ${resolved.candidates.join("、")}）。正式名で記入してください`,
      })
      return null
    }
    if (resolved.kind === "unknown") {
      issues.push({
        line: lineNo,
        message: `関係性一覧の${role}「${candidate}」を登録済みのシートに解決できません。キャラシートを作成するか正式名を確認してください`,
      })
      return candidate
    }
    if (resolved.name !== candidate) {
      issues.push({
        line: lineNo,
        message: `関係性一覧の${role}「${candidate}」を「${resolved.name}」として参照しています。正式名への更新を確認してください`,
      })
    }
    return resolved.name
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const trimmed = lines[i].trim()

    if (fence) {
      if (isClosingCodeFence(trimmed, fence)) fence = null
      continue
    }
    const openFence = trimmed.match(/^(`{3,}|~{3,})/)
    if (openFence) {
      fence = { char: openFence[1][0], len: openFence[1].length }
      continue
    }

    if (RELATIONSHIPS_SECTION_HEADING.test(trimmed)) {
      hasSection = true
      inSection = true
      currentMapping = null
      awaitingTableHeader = true
      invalidCurrentTable = false
      continue
    }
    if (!inSection) continue

    if (TOP_OR_SECOND_HEADING.test(trimmed)) {
      inSection = false
      currentMapping = null
      continue
    }

    if (/^#{3,6}\s+\S/.test(trimmed)) {
      currentMapping = null
      awaitingTableHeader = true
      invalidCurrentTable = false
      continue
    }

    if (!trimmed.startsWith("|")) {
      if (!awaitingTableHeader) {
        currentMapping = null
        awaitingTableHeader = true
        invalidCurrentTable = false
      }
      continue
    }

    const cells = splitMarkdownTableCells(trimmed)
    if (awaitingTableHeader) {
      awaitingTableHeader = false
      currentMapping = resolveColumnMapping(cells)
      if (!currentMapping) {
        invalidCurrentTable = true
        issues.push({
          line: lineNo,
          message: "「## 関係性一覧」の表には必須列「主体」「相手」「関係・距離感」を含めてください",
        })
      }
      continue
    }

    if (invalidCurrentTable || !currentMapping) continue
    if (isSeparatorRow(cells)) continue
    if (cells.every((c) => c.length === 0)) continue

    const rawSubject = cells[currentMapping.subjectIdx] ?? ""
    const rawTarget = cells[currentMapping.targetIdx] ?? ""
    const rawRelation = cells[currentMapping.relationIdx] ?? ""
    const rawPeriod = currentMapping.periodIdx >= 0 ? (cells[currentMapping.periodIdx] ?? "") : ""
    const rawInteraction = currentMapping.interactionIdx >= 0 ? (cells[currentMapping.interactionIdx] ?? "") : ""

    const subjEmpty = isPlaceholderCell(rawSubject)
    const targEmpty = isPlaceholderCell(rawTarget)
    const relEmpty = isPlaceholderCell(rawRelation)

    // 必須列がすべて未記入（または雛形プレースホルダ）の行は雛形としてスキップする
    if (subjEmpty && targEmpty && relEmpty) continue
    if (subjEmpty || targEmpty || relEmpty) {
      const missing: string[] = []
      if (subjEmpty) missing.push("主体")
      if (targEmpty) missing.push("相手")
      if (relEmpty) missing.push("関係・距離感")
      issues.push({
        line: lineNo,
        message: `関係性一覧の必須項目（${missing.join("・")}）が未記入です`,
      })
      continue
    }

    let period = INITIAL_PERIOD
    if (!isPlaceholderCell(rawPeriod) && !DASH_ONLY_VALUE.test(rawPeriod.trim())) {
      const periodErr = validateProfilePeriodName(rawPeriod)
      if (periodErr) {
        issues.push({ line: lineNo, message: periodErr })
        continue
      }
      period = rawPeriod.trim()
    }

    const subject = resolveEndpoint(rawSubject, "主体", lineNo)
    const target = resolveEndpoint(rawTarget, "相手", lineNo)
    if (!subject || !target) continue

    if (subject === target) {
      issues.push({
        line: lineNo,
        message: `関係性一覧で同じ人物どうし（${subject} → ${target}）は指定できません`,
      })
      continue
    }

    let interaction: string | undefined
    if (
      !isPlaceholderCell(rawInteraction) &&
      !DASH_ONLY_VALUE.test(rawInteraction.trim()) &&
      !NONE_INTERACTION_VALUE.test(rawInteraction.trim())
    ) {
      interaction = rawInteraction.trim()
    }

    periods.add(period)
    const pk = `${subject}\0${target}\0${period}`
    const prev = entryMap.get(pk)
    if (prev) {
      issues.push({
        line: lineNo,
        message: `関係性一覧の主キー（${subject} → ${target}、時期: ${period}）が${prev.line}行目と重複しています。1行にまとめてください`,
      })
    }
    entryMap.set(pk, {
      subject,
      target,
      period,
      relation: rawRelation.trim(),
      ...(interaction ? { interaction } : {}),
      line: lineNo,
    })
  }

  return {
    hasSection,
    entries: [...entryMap.values()],
    periods: [...periods],
    issues,
  }
}

/**
 * `## 👤 登場人物` に載せる `profiles.md` から、抽出済みの `## 関係性一覧` 節を取り除く。
 * 取り除いた結果、文書タイトル（`# ...`）と案内引用（`> ...`）しか残らない場合は空文字を返す。
 */
export function stripExtractedRelationshipsSection(content: string): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const kept: string[] = []
  let inSection = false
  let fence: { char: string; len: number } | null = null

  for (const line of lines) {
    const trimmed = line.trim()
    if (fence) {
      if (!inSection) kept.push(line)
      if (isClosingCodeFence(trimmed, fence)) fence = null
      continue
    }
    const openFence = trimmed.match(/^(`{3,}|~{3,})/)
    if (openFence) {
      if (!inSection) kept.push(line)
      fence = { char: openFence[1][0], len: openFence[1].length }
      continue
    }
    if (RELATIONSHIPS_SECTION_HEADING.test(trimmed)) {
      inSection = true
      continue
    }
    if (inSection && TOP_OR_SECOND_HEADING.test(trimmed)) {
      inSection = false
    }
    if (!inSection) kept.push(line)
  }

  const cleaned = kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

  const hasSubstantiveBody = cleaned
    .split("\n")
    .map((l) => l.trim())
    .some((l) => l.length > 0 && !/^#\s+/.test(l) && !l.startsWith(">"))

  return hasSubstantiveBody ? cleaned : ""
}

/** `novel_status` 向けの `characters/profiles.md` 関係性一覧の診断 */
export function diagnoseRelationshipsDoc(
  profilesContent: string | null,
  index: CharacterIndex,
): { warnings: string[]; periods: Set<string> } {
  const periods = new Set<string>([INITIAL_PERIOD])
  if (!profilesContent || !profilesContent.trim()) {
    return { warnings: [], periods }
  }
  const extracted = extractRelationshipsProfile(profilesContent, index)
  for (const p of extracted.periods) periods.add(p)
  const warnings = extracted.issues.map((iss) => `characters/profiles.md:${iss.line}: ${iss.message}`)
  return { warnings, periods }
}

/**
 * 指定時期のベースライン関係（`profiles.md`）と、その時点の `state.json` 関係差分を上書き統合する。
 * `state.json` で更新された方向は新しい関係で上書きし、初期の `接し方・掛け合い` は隠す（`null` で上書きを消した場合は復活）。
 */
export function mergeRelationships(params: {
  entries: ProfileRelationshipEntry[]
  basePeriod: string
  states: ResolvedCharacter[]
}): ResolvedRelationshipEdge[] {
  const edgeMap = new Map<string, ResolvedRelationshipEdge>()

  for (const e of params.entries) {
    if (e.period !== params.basePeriod) continue
    edgeMap.set(`${e.subject}\0${e.target}`, {
      subject: e.subject,
      target: e.target,
      relation: e.relation,
      ...(e.interaction ? { interaction: e.interaction } : {}),
    })
  }

  for (const c of params.states) {
    for (const [target, relation] of Object.entries(c.relationships)) {
      if (c.name === target) continue
      const updatedAt = c.changedAt[`relationships.${target}`]
      edgeMap.set(`${c.name}\0${target}`, {
        subject: c.name,
        target,
        relation,
        ...(updatedAt ? { updatedAt } : {}),
      })
    }
  }

  return [...edgeMap.values()]
}

interface RelationshipPairGroup {
  left: string
  right: string
  bidirectional: boolean
  edges: ResolvedRelationshipEdge[]
  /** 0: 両方登場 / 1: 片方のみ登場 / 2: 両方非登場 */
  tier: 0 | 1 | 2
  primaryRank: number
  secondaryRank: number
  order: number
}

const charLen = (s: string): number => [...s].length

function computePersonRank(
  name: string,
  ranks: Map<string, number>,
  chapterText: string,
  tail: string,
): number {
  const direct = ranks.get(name)
  if (direct !== undefined) return direct
  if (charLen(name) >= 2) {
    if (chapterText.includes(name)) return 1.5
    if (tail.includes(name)) return 3.5
  }
  return Number.POSITIVE_INFINITY
}

function buildPairGroups(
  edges: ResolvedRelationshipEdge[],
  ranks: Map<string, number>,
  chapterText: string,
  tail: string,
): RelationshipPairGroup[] {
  const rawGroups = new Map<string, { firstSubject: string; secondTarget: string; edges: ResolvedRelationshipEdge[]; order: number }>()
  let seq = 0
  for (const edge of edges) {
    const key = [edge.subject, edge.target].sort().join("\0")
    const existing = rawGroups.get(key)
    if (existing) {
      existing.edges.push(edge)
    } else {
      rawGroups.set(key, {
        firstSubject: edge.subject,
        secondTarget: edge.target,
        edges: [edge],
        order: seq++,
      })
    }
  }

  const groups: RelationshipPairGroup[] = []
  for (const g of rawGroups.values()) {
    const bidirectional = g.edges.length >= 2
    let left = g.firstSubject
    let right = g.secondTarget

    const rFirst = computePersonRank(left, ranks, chapterText, tail)
    const rSecond = computePersonRank(right, ranks, chapterText, tail)

    if (bidirectional && rSecond < rFirst) {
      ;[left, right] = [right, left]
    }

    const rL = computePersonRank(left, ranks, chapterText, tail)
    const rR = computePersonRank(right, ranks, chapterText, tail)
    const lPresent = Number.isFinite(rL)
    const rPresent = Number.isFinite(rR)
    const tier: 0 | 1 | 2 = lPresent && rPresent ? 0 : lPresent || rPresent ? 1 : 2

    const orderedEdges = bidirectional
      ? [...g.edges].sort((a, b) => (a.subject === left ? -1 : b.subject === left ? 1 : 0))
      : g.edges

    groups.push({
      left,
      right,
      bidirectional,
      edges: orderedEdges,
      tier,
      primaryRank: Math.min(rL, rR),
      secondaryRank: Math.max(rL, rR),
      order: g.order,
    })
  }

  return groups.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier
    if (a.primaryRank !== b.primaryRank) return a.primaryRank - b.primaryRank
    if (a.secondaryRank !== b.secondaryRank) return a.secondaryRank - b.secondaryRank
    return a.order - b.order
  })
}

function formatPairGroup(group: RelationshipPairGroup, unit: ChapterUnit, includeInteraction: boolean): string {
  const heading = group.bidirectional
    ? `### ${group.left} ⇄ ${group.right}`
    : `### ${group.left} → ${group.right}`
  const lines = [heading]
  for (const edge of group.edges) {
    const updated = edge.updatedAt ? `（${sectionLabel(edge.updatedAt, unit)}で更新）` : ""
    const inter = includeInteraction && edge.interaction ? ` ／ 接し方・掛け合い: ${edge.interaction}` : ""
    lines.push(`- ${edge.subject} → ${edge.target}: ${edge.relation}${updated}${inter}`)
  }
  return lines.join("\n")
}

function pairLabel(group: RelationshipPairGroup): string {
  return group.bidirectional ? `${group.left}⇄${group.right}` : `${group.left}→${group.right}`
}

/**
 * 統合済みの関係性エッジ群をペア単位で整形し、`limits.relationships` 超過時は段階的省略を行う。
 */
export function renderRelationshipsContext(params: RenderRelationshipsParams): string {
  if (params.edges.length === 0) return ""
  const limit = Math.max(1, params.limit)
  const groups = buildPairGroups(params.edges, params.ranks, params.chapterText, params.tail)
  if (groups.length === 0) return ""

  const fullText = groups.map((g) => formatPairGroup(g, params.unit, true)).join("\n\n")
  if (charLen(fullText) <= limit) return fullText

  const hasTier0 = groups.some((g) => g.tier === 0)
  const hasTier1 = groups.some((g) => g.tier === 1)

  let active = groups.map((g) => ({ group: g, includeInteraction: true }))
  let droppedTier2 = false
  let droppedTier1 = false
  let droppedInteraction = false

  const buildNotice = (): string => {
    const cats: string[] = []
    if (droppedTier2) cats.push("非登場人物どうしの関係")
    if (droppedTier1) cats.push("非登場人物を含む関係")
    if (droppedInteraction) cats.push("接し方・掛け合い補足")
    if (cats.length === 0) return ""
    return `…（枠に収めるため一部省略: ${cats.join("、")}。全文は characters/profiles.md と state.json を参照／limits.relationships で枠を広げられます）`
  }

  const renderCurrent = (): string => {
    const body = active.map((item) => formatPairGroup(item.group, params.unit, item.includeInteraction)).join("\n\n")
    const notice = buildNotice()
    if (!notice) return body
    return body ? `${body}\n${notice}` : notice
  }

  // 段階1: 両方非登場のペア（Tier 2）を末尾から削る（Tier 0 または Tier 1 がある場合は全削除可、無い場合は最低1件残す）
  for (let i = active.length - 1; i >= 0 && charLen(renderCurrent()) > limit; i--) {
    if (active[i].group.tier !== 2) continue
    if (!hasTier0 && !hasTier1 && active.length <= 1) break
    active.splice(i, 1)
    droppedTier2 = true
  }
  if (charLen(renderCurrent()) <= limit) return renderCurrent()

  // 段階2: 片方のみ登場のペア（Tier 1）を末尾から削る（Tier 0 がある場合は全削除可、無い場合は最低1件残す）
  for (let i = active.length - 1; i >= 0 && charLen(renderCurrent()) > limit; i--) {
    if (active[i].group.tier !== 1) continue
    if (!hasTier0 && active.length <= 1) break
    active.splice(i, 1)
    droppedTier1 = true
  }
  if (charLen(renderCurrent()) <= limit) return renderCurrent()

  // 段階3: 残ったペアの「接し方・掛け合い」補足を末尾から削る
  for (let i = active.length - 1; i >= 0 && charLen(renderCurrent()) > limit; i--) {
    if (!active[i].group.edges.some((e) => Boolean(e.interaction))) continue
    active[i].includeInteraction = false
    droppedInteraction = true
  }
  if (charLen(renderCurrent()) <= limit) return renderCurrent()

  // 段階4: それでも枠を超える場合は先頭の上位ペアから入る分だけ詰め、溢れたペア名を通知する
  const placedBlocks: string[] = []
  const droppedPairs: string[] = []
  let cutPair: string | null = null

  for (let i = 0; i < active.length; i++) {
    const block = formatPairGroup(active[i].group, params.unit, active[i].includeInteraction)
    const restNames = active.slice(i + 1).map((x) => pairLabel(x.group))
    const suffixIfStopAfter =
      restNames.length > 0 || droppedTier2 || droppedTier1 || droppedInteraction
        ? `\n…（枠が足りず省略: ${[
            ...(restNames.length > 0 ? [restNames.join("、")] : []),
            ...(droppedTier2 ? ["非登場ペア"] : []),
            ...(droppedTier1 ? ["片方非登場ペア"] : []),
            ...(droppedInteraction ? ["接し方補足"] : []),
          ].join("／")}。limits.relationships で枠を広げられます）`
        : ""
    const candidate =
      (placedBlocks.length > 0 ? `${placedBlocks.join("\n\n")}\n\n${block}` : block) + suffixIfStopAfter
    if (droppedPairs.length === 0 && charLen(candidate) <= limit) {
      placedBlocks.push(block)
    } else if (placedBlocks.length === 0) {
      cutPair = pairLabel(active[i].group)
      droppedPairs.push(...restNames)
      const tailNote = `\n…（枠が足りず省略: ${[cutPair + "の途中から", ...droppedPairs].join("、")}。limits.relationships で枠を広げられます）`
      const room = Math.max(0, limit - charLen(tailNote))
      if (room > 0) {
        return truncateChars(block, room)[0] + tailNote
      }
      return truncateChars(`${block}${tailNote}`, limit)[0]
    } else {
      droppedPairs.push(pairLabel(active[i].group))
    }
  }

  let out = placedBlocks.join("\n\n")
  if (droppedPairs.length > 0 || droppedTier2 || droppedTier1 || droppedInteraction) {
    const parts = [
      ...(droppedPairs.length > 0 ? [droppedPairs.join("、")] : []),
      ...(droppedTier2 ? ["非登場人物どうしの関係"] : []),
      ...(droppedTier1 ? ["非登場人物を含む関係"] : []),
      ...(droppedInteraction ? ["接し方・掛け合い補足"] : []),
    ]
    const note = `\n…（枠が足りず省略: ${parts.join("／")}。limits.relationships で枠を広げられます）`
    if (charLen(out) + charLen(note) <= limit) out += note
    else out = truncateChars(out, Math.max(0, limit - charLen(note)))[0] + note
  }
  return out
}
