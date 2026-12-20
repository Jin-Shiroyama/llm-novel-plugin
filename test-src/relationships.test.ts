import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { LIMITS } from "../src/core/constants.js"
import { CONFIG_TEMPLATE, CHARACTER_PROFILES_TEMPLATE } from "../src/core/templates.js"
import { buildCharacterIndex } from "../src/core/character-names.js"
import {
  extractRelationshipsProfile,
  stripExtractedRelationshipsSection,
  mergeRelationships,
  renderRelationshipsContext,
} from "../src/core/relationships.js"
import {
  parseSectionTimepoint,
  validateProfilePeriodName,
  validateStateTimelineName,
} from "../src/core/timepoint.js"
import { parseCharacterUpdates } from "../src/core/records.js"
import { withoutPovFields } from "../src/core/pov.js"
import { novelContextExecute } from "../src/tools/context.js"
import { novelStatusExecute } from "../src/tools/status.js"
import { novelUpdateExecute } from "../src/tools/track.js"

function makeProject(
  t: { after: (fn: () => void) => void },
  files: Record<string, string>,
): { projectDir: string } {
  const projectDir = mkdtempSync(join(tmpdir(), "novel-rel-"))
  t.after(() => rmSync(projectDir, { recursive: true, force: true }))
  for (const [rel, body] of Object.entries(files)) {
    const full = join(projectDir, ".novel", rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body, "utf-8")
  }
  return { projectDir }
}

const baseConfig = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    title: "関係性テスト作品",
    genre: "ラブコメ",
    storyMode: "episodic",
    seriousness: "light",
    worldBuilding: "minimal",
    targetWords: 30000,
    chapterCount: 10,
    serial: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    currentPhase: "writing",
    ...extra,
  })

const CHAR_YUUMA = `# 佐伯悠真
## 基本情報
- **名前**：佐伯 悠真
- **呼称**：佐伯、悠真
## ことばづかい
- **一人称**：俺
- **丁寧さの基本**：同級生にはため口
### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 白瀬栞 | 白瀬 | ため口 | 親しくなったら「栞」 |
| 黒田駿介 | 黒田先輩 | 敬語 | そのまま |
`

const CHAR_SHIORI = `# 白瀬栞
## 基本情報
- **名前**：白瀬 栞
- **呼称**：白瀬、栞
## ことばづかい
- **一人称**：私
- **丁寧さの基本**：誰にでも丁寧語
### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 佐伯悠真 | 佐伯くん | 丁寧語 | 距離が縮まったら「悠真くん」 |
`

const CHAR_KURODA = `# 黒田駿介
## 基本情報
- **名前**：黒田 駿介
- **呼称**：黒田、駿介、黒田先輩
## ことばづかい
- **一人称**：俺
`

describe("既定値・雛形と関係性一覧の抽出・診断", () => {
  test("LIMITS.relationships と CHARACTER_PROFILES_TEMPLATE が有向テーブル形式を持つ", () => {
    assert.equal(LIMITS.relationships, 3000)
    assert.equal(CONFIG_TEMPLATE.limits.relationships, 3000)
    assert.match(CHARACTER_PROFILES_TEMPLATE, /## 関係性一覧/)
    assert.match(CHARACTER_PROFILES_TEMPLATE, /\|\s*主体\s*\|\s*相手\s*\|\s*時期\s*\|\s*関係・距離感\s*\|\s*接し方・掛け合い\s*\|/)
    assert.doesNotMatch(CHARACTER_PROFILES_TEMPLATE, /関係性マップ/)
  })

  test("雛形のプレースホルダ行は無警告でスキップし、複数時期・エスケープ縦棒・下位見出し分割を読み取る", () => {
    const index = buildCharacterIndex([
      { label: "佐伯悠真", content: CHAR_YUUMA, aliases: ["佐伯", "悠真"] },
      { label: "白瀬栞", content: CHAR_SHIORI, aliases: ["白瀬", "栞"] },
      { label: "黒田駿介", content: CHAR_KURODA, aliases: ["黒田", "駿介", "黒田先輩"] },
    ])

    // 雛形そのままなら 0 件・警告なし
    const untouched = extractRelationshipsProfile(CHARACTER_PROFILES_TEMPLATE, index)
    assert.equal(untouched.hasSection, true)
    assert.deepEqual(untouched.entries, [])
    assert.deepEqual(untouched.issues, [])

    const doc = `# 登場人物一覧

## 一覧
| 名前 | 立場 | 魅力 | 状態 |
|---|---|---|---|
| 佐伯悠真 | 主人公 | 料理好き | 健在 |

## 関係性一覧

\`\`\`markdown
| 主体 | 相手 | 時期 | 関係・距離感 | 接し方・掛け合い |
|---|---|---|---|---|
| 偽データ | 偽相手 | 初期 | コードフェンス内は読まない | 無視 |
\`\`\`

| 主体 | 相手 | 時期 | 関係・距離感 | 接し方・掛け合い |
|---|---|---|---|---|
| 佐伯悠真 | 白瀬栞 | | 弁当を狙われるクラスメイト | 屁理屈にツッコむ \\| 笑顔には弱い |
| 白瀬栞 | 佐伯悠真 | - | 貴重な試食提供者 | なし |

### 過去（中学時代）
| 主体 | 相手 | 時期 | 関係・距離感 |
|---|---|---|
| 佐伯悠真 | 白瀬栞 | 中学時代 | 隣のクラスの顔見知り |
`
    const parsed = extractRelationshipsProfile(doc, index)
    assert.equal(parsed.issues.length, 0, JSON.stringify(parsed.issues))
    assert.equal(parsed.entries.length, 3)
    assert.deepEqual(parsed.periods, ["初期", "中学時代"])
    assert.equal(parsed.entries[0].period, "初期")
    assert.equal(parsed.entries[0].interaction, "屁理屈にツッコむ | 笑顔には弱い")
    assert.equal(parsed.entries[1].period, "初期")
    assert.equal(parsed.entries[1].interaction, undefined)
    assert.equal(parsed.entries[2].period, "中学時代")

    const stripped = stripExtractedRelationshipsSection(doc)
    assert.ok(stripped.includes("## 一覧"))
    assert.ok(!stripped.includes("## 関係性一覧"))
    assert.ok(!stripped.includes("弁当を狙われる"))
  })

  test("呼称解決案内・曖昧名・未登録名・自己参照・複合主キー重複・予約時期名を診断する", () => {
    const index = buildCharacterIndex([
      { label: "佐伯悠真", content: "# 佐伯悠真\n- **呼称**：佐伯、悠真", aliases: ["佐伯", "悠真"] },
      { label: "佐伯美咲", content: "# 佐伯美咲\n- **呼称**：佐伯、美咲", aliases: ["佐伯", "美咲"] },
      { label: "白瀬栞", content: CHAR_SHIORI, aliases: ["白瀬", "栞"] },
    ])

    const doc = `## 関係性一覧
| 主体 | 相手 | 時期 | 関係・距離感 | 接し方・掛け合い |
|---|---|---|---|---|
| 悠真 | 白瀬栞 | 初期 | 呼称で指定（一意解決＋案内） | ツッコミ |
| 佐伯悠真 | 白瀬栞 | 初期 | 正式名で同じ主キーが重複 | 上書き |
| 佐伯 | 白瀬栞 | 初期 | 曖昧な姓（不採用） | - |
| 白瀬栞 | 白瀬栞 | 初期 | 自己参照（不採用） | - |
| 白瀬栞 | 謎の転校生 | 初期 | シート未登録の相手 | - |
| 白瀬栞 | 佐伯悠真 | 第3話 | 節ラベルと紛らわしい時期名 | - |
| 白瀬栞 | 佐伯悠真 | 現在 | 予約語の時期名 | - |
| 白瀬栞 | | 初期 | 相手欠落 | - |
`
    const parsed = extractRelationshipsProfile(doc, index)
    // 有効に残るのは (佐伯悠真→白瀬栞, 初期) [上書き後1件] と (白瀬栞→謎の転校生, 初期) の2件
    assert.equal(parsed.entries.length, 2)
    assert.equal(parsed.entries[0].relation, "正式名で同じ主キーが重複")
    const msgs = parsed.issues.map((x) => x.message).join("\n")
    assert.match(msgs, /「悠真」を「佐伯悠真」として参照/)
    assert.match(msgs, /主キー（佐伯悠真 → 白瀬栞、時期: 初期）が4行目と重複/)
    assert.match(msgs, /「佐伯」を一人に確定できません/)
    assert.match(msgs, /同じ人物どうし（白瀬栞 → 白瀬栞）/)
    assert.match(msgs, /「謎の転校生」を登録済みのシートに解決できません/)
    assert.match(msgs, /時期「第3話」は話・節の時点指定と紛らわしい/)
    assert.match(msgs, /時期「現在」は予約語のため使えません/)
    assert.match(msgs, /必須項目（相手）が未記入/)
  })
})

describe("参照時点・timeline 名の解析と検証", () => {
  test("節スナップショットと一般の時期名を正確に区別する", () => {
    assert.deepEqual(parseSectionTimepoint("第3話"), {
      kind: "section",
      target: { kind: "chapter", chapter: 3 },
      inclusive: true,
    })
    assert.deepEqual(parseSectionTimepoint("第3話終了時点"), {
      kind: "section",
      target: { kind: "chapter", chapter: 3 },
      inclusive: true,
    })
    assert.deepEqual(parseSectionTimepoint("第3話の前"), {
      kind: "section",
      target: { kind: "chapter", chapter: 3 },
      inclusive: false,
    })
    assert.deepEqual(parseSectionTimepoint("プロローグの前"), {
      kind: "section",
      target: { kind: "prologue" },
      inclusive: false,
    })
    assert.deepEqual(parseSectionTimepoint("幕間（第2話のあと）"), {
      kind: "section",
      target: { kind: "interlude", chapter: 2, index: 1 },
      inclusive: true,
    })
    assert.deepEqual(parseSectionTimepoint("幕間（第2話のあと）の前"), {
      kind: "section",
      target: { kind: "interlude", chapter: 2, index: 1 },
      inclusive: false,
    })
    // 壊れた節指定
    assert.deepEqual(parseSectionTimepoint("第0話"), { kind: "malformed" })
    assert.deepEqual(parseSectionTimepoint("幕間"), { kind: "malformed" })
    assert.deepEqual(parseSectionTimepoint("幕間（2話）"), { kind: "malformed" })
    // 一般の時期名（「〜時点」「〜の前」を含んでも節でなければ null → timeline 扱い）
    assert.equal(parseSectionTimepoint("3年前"), null)
    assert.equal(parseSectionTimepoint("中学時代"), null)
    assert.equal(parseSectionTimepoint("入学時点"), null)
    assert.equal(parseSectionTimepoint("大戦の前"), null)

    assert.equal(validateProfilePeriodName("初期"), null)
    assert.equal(validateProfilePeriodName("3年前"), null)
    assert.ok(validateProfilePeriodName("現在") !== null)
    assert.ok(validateProfilePeriodName("第2話") !== null)

    assert.equal(validateStateTimelineName("3年前"), null)
    assert.ok(validateStateTimelineName("初期") !== null)
    assert.ok(validateStateTimelineName("現在") !== null)
    assert.ok(validateStateTimelineName("本編") !== null)
    assert.ok(validateStateTimelineName("main") !== null)
    assert.ok(validateStateTimelineName("第2話") !== null)
  })

  test("parseCharacterUpdates は有効な timeline を通し、予約語 timeline を拒否する", () => {
    const ok = parseCharacterUpdates(
      JSON.stringify({
        timeline: " 3年前 ",
        updates: [{ name: "佐伯悠真", changes: { relationships: { 白瀬栞: "初対面" } } }],
      }),
    )
    assert.equal(ok.ok, true)
    if (ok.ok) assert.equal(ok.value.timeline, "3年前")

    for (const bad of ["", "   ", "現在", "本編", "初期", "main", "なし", "第3話"]) {
      const res = parseCharacterUpdates(JSON.stringify({ timeline: bad, updates: [] }))
      assert.equal(res.ok, false, `timeline="${bad}" は拒否されること`)
    }
  })

  test("withoutPovFields は参照時点の行も出現検索から除外する", () => {
    const text = withoutPovFields(
      "- **視点キャラ**：佐伯悠真\n- **登場人物**：白瀬栞\n- **参照時点**：黒田駿介加入前\n悠真が歩く。",
    )
    assert.equal(text, "悠真が歩く。")
  })
})

describe("状態差分マージ・段階的省略・過去編／回想の時点連動", () => {
  const PROFILES = `# 登場人物一覧

## 一覧
| 名前 | 立場 | 魅力 | 状態 |
|---|---|---|---|
| 佐伯悠真 | 主人公 | 料理好き | 健在 |
| 白瀬栞 | ヒロイン | 図書委員 | 健在 |
| 黒田駿介 | 先輩 | 漫研部長 | 健在 |

## 関係性一覧
| 主体 | 相手 | 時期 | 関係・距離感 | 接し方・掛け合い |
|---|---|---|---|---|
| 佐伯悠真 | 白瀬栞 | 初期 | 弁当を狙われるクラスメイト | 屁理屈にツッコみつつ世話を焼く |
| 白瀬栞 | 佐伯悠真 | 初期 | 理想のおかずを作る試食提供者 | 真顔で理屈を並べておかずを要求する |
| 佐伯悠真 | 黒田駿介 | 初期 | 文化祭へ巻き込んでくる先輩 | 豪快なノリに振り回される |
| 佐伯悠真 | 白瀬栞 | 中学時代 | 隣のクラスの顔見知り | 挨拶程度でまだ遠慮がある |
| 白瀬栞 | 佐伯悠真 | 中学時代 | 名前だけ知っている隣クラスの男子 | 事務的に会釈するだけ |
`

  test("本編の関係更新と null による初期設定への復元、既出時点（第2話・第2話の前・初期）の一括復元", async (t) => {
    const ctx = makeProject(t, {
      "config.json": baseConfig(),
      "characters/profiles.md": PROFILES,
      "characters/佐伯悠真.md": CHAR_YUUMA,
      "characters/白瀬栞.md": CHAR_SHIORI,
      "characters/黒田駿介.md": CHAR_KURODA,
      "outline/chapter-001.md": "悠真と白瀬と黒田が話す。",
      "outline/chapter-002.md": "悠真と白瀬と黒田が話す。",
      "outline/chapter-003.md": "悠真と白瀬と黒田が話す。",
      "outline/chapter-004.md": "悠真と白瀬と黒田が話す。",
    })

    // 第1話: まだ関係変化なし
    await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 1,
        content: JSON.stringify({
          updates: [{ name: "佐伯悠真", changes: { lists: { 所持品: { added: ["弁当箱"] } } } }],
        }),
      },
      ctx,
    )

    // 第2話: 白瀬との関係と呼び方が変化、黒田には怪我
    await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 2,
        content: JSON.stringify({
          updates: [
            {
              name: "白瀬栞",
              changes: {
                relationships: { 佐伯悠真: "放課後を心待ちにする秘密の相棒。好物の前では素直に微笑む" },
                speech: { addressTerms: { 佐伯悠真: "悠真くん（丁寧語）" } },
              },
            },
            {
              name: "黒田駿介",
              changes: { physicalState: "右手首を捻挫" },
            },
          ],
        }),
      },
      ctx,
    )

    // 第3話: 黒田が退場（retired）、白瀬がさらに呼び方を「悠真」に変える
    await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 3,
        content: JSON.stringify({
          updates: [
            {
              name: "白瀬栞",
              changes: {
                relationships: { 佐伯悠真: "お互いの家を行き来する恋人同然の距離" },
                speech: { addressTerms: { 佐伯悠真: "悠真（少し砕けた丁寧語）" } },
              },
            },
            {
              name: "黒田駿介",
              changes: { status: "retired", mentalState: "卒業して進学" },
            },
          ],
        }),
      },
      ctx,
    )

    // 1. 第4話（通常＝現在）: 第3話終了時点が反映され、旧接し方（真顔で理屈…）は隠れ、状態欄に関係が重複しない
    const ch4Current = await novelContextExecute({ chapterNumber: 4, includePrompts: false }, ctx)
    assert.match(ch4Current, /## 🔗 キャラクターの関係性 \(P1 — 距離感と掛け合い\)/)
    assert.match(ch4Current, /### 佐伯悠真 ⇄ 白瀬栞/)
    assert.match(ch4Current, /白瀬栞 → 佐伯悠真: お互いの家を行き来する恋人同然の距離（第3話で更新）/)
    assert.doesNotMatch(ch4Current, /真顔で理屈を並べておかずを要求する/, "上書きされた方向の旧接し方は隠れること")
    assert.match(ch4Current, /屁理屈にツッコみつつ世話を焼く/, "未更新の悠真→白瀬の初期接し方は残ること")
    assert.match(ch4Current, /悠真（少し砕けた丁寧語）/)
    assert.match(ch4Current, /\*\*黒田駿介\*\*【退場（第3話）】/)
    assert.doesNotMatch(ch4Current.split("## 🔄 登場人物の現在の状態")[1] ?? "", /関係:/)

    // 2. 第4話で「参照時点: 第2話」（既出回想）を指定 → 関係・呼び方・状態（黒田はまだ退場前！）が一括で第2話終了時点に戻る
    writeFileSync(
      join(ctx.projectDir, ".novel/outline/chapter-004.md"),
      "- **参照時点**：第2話\n悠真と白瀬と黒田が話す。",
      "utf-8",
    )
    const ch4AtCh2 = await novelContextExecute({ chapterNumber: 4, includePrompts: false }, ctx)
    assert.match(ch4AtCh2, /## 🕰️ 参照時点/)
    assert.match(ch4AtCh2, /第4話: 第2話の終わり時点/)
    assert.match(ch4AtCh2, /回想内の当時の関係や状態で本編現在の state\.json を上書きしないでください/)
    assert.match(ch4AtCh2, /## 🔗 キャラクターの関係性（参照時点: 第2話の終わり時点）/)
    assert.match(ch4AtCh2, /放課後を心待ちにする秘密の相棒/)
    assert.doesNotMatch(ch4AtCh2, /恋人同然の距離/)
    assert.match(ch4AtCh2, /悠真くん（丁寧語）/)
    assert.doesNotMatch(ch4AtCh2, /【退場/)
    assert.match(ch4AtCh2, /右手首を捻挫/)

    // 3. 第4話で「参照時点: 第2話の前」を指定 → 第1話終了時点（白瀬は初期関係＆「佐伯くん」＋4列目条件、弁当箱は所持）
    writeFileSync(
      join(ctx.projectDir, ".novel/outline/chapter-004.md"),
      "- **参照時点**：第2話の前\n悠真と白瀬と黒田が話す。",
      "utf-8",
    )
    const ch4BeforeCh2 = await novelContextExecute({ chapterNumber: 4, includePrompts: false }, ctx)
    assert.match(ch4BeforeCh2, /理想のおかずを作る試食提供者/)
    assert.match(ch4BeforeCh2, /真顔で理屈を並べておかずを要求する/)
    assert.match(ch4BeforeCh2, /佐伯くん（丁寧語）［変わるとき: 距離が縮まったら「悠真くん」］/)
    assert.match(ch4BeforeCh2, /所持品: 弁当箱/)
    assert.doesNotMatch(ch4BeforeCh2, /右手首を捻挫/)

    // 4. 第4話で「参照時点: 初期」を指定 → state.json 未適用（弁当箱すら無い開始前）
    writeFileSync(
      join(ctx.projectDir, ".novel/outline/chapter-004.md"),
      "- **参照時点**：初期\n悠真と白瀬と黒田が話す。",
      "utf-8",
    )
    const ch4Initial = await novelContextExecute({ chapterNumber: 4, includePrompts: false }, ctx)
    assert.match(ch4Initial, /## 🔗 キャラクターの関係性（参照時点: 初期（本編開始前））/)
    assert.doesNotMatch(ch4Initial, /所持品: 弁当箱/)
    assert.doesNotMatch(ch4Initial, /## 🔄 登場人物の現在の状態/)

    // 5. null で関係上書きを取り消すと profiles.md の初期関係と初期接し方が復活する
    writeFileSync(join(ctx.projectDir, ".novel/outline/chapter-005.md"), "悠真と白瀬が話す。", "utf-8")
    await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 4,
        content: JSON.stringify({
          updates: [{ name: "白瀬栞", changes: { relationships: { 佐伯悠真: null } } }],
        }),
      },
      ctx,
    )
    const ch5Reset = await novelContextExecute({ chapterNumber: 5, includePrompts: false }, ctx)
    assert.match(ch5Reset, /白瀬栞 → 佐伯悠真: 理想のおかずを作る試食提供者 ／ 接し方・掛け合い: 真顔で理屈を並べておかずを要求する/)
  })

  test("本編以前の複数話過去編アーク（timeline 分離）と本編復帰、status の記録済み判定", async (t) => {
    const ctx = makeProject(t, {
      "config.json": baseConfig(),
      "characters/profiles.md": PROFILES,
      "characters/佐伯悠真.md": CHAR_YUUMA,
      "characters/白瀬栞.md": CHAR_SHIORI,
      "characters/黒田駿介.md": CHAR_KURODA,
      "chapters/chapter-001.md": "# 第1話 現在編\n\n本文。",
      "chapters/chapter-002.md": "# 第2話 中学編その1\n\n本文。",
      "outline/chapter-001.md": "悠真と白瀬が話す。",
      "outline/chapter-002.md": "- **参照時点**：中学時代\n悠真と白瀬が話す。",
      "outline/chapter-003.md": "- **参照時点**：中学時代\n悠真と白瀬が話す。",
      "outline/chapter-004.md": "悠真と白瀬が話す。",
      "summary.md": "# あらすじ\n\n## 第1話\n現在。\n\n## 第2話\n中学過去編。\n",
    })

    // 第1話（本編）で関係と呼び方が親密化
    await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 1,
        content: JSON.stringify({
          updates: [
            {
              name: "佐伯悠真",
              changes: {
                mentalState: "本編での安心感",
                relationships: { 白瀬栞: "毎日一緒に昼を食べる相棒" },
                speech: { addressTerms: { 白瀬栞: "栞（ため口）" } },
              },
            },
          ],
        }),
      },
      ctx,
    )

    // 第2話（中学時代・1話目）: 本編第1話の変化は一切混ざらず、中学時代の初期設定が出る
    const ch2Past = await novelContextExecute({ chapterNumber: 2, includePrompts: false }, ctx)
    assert.match(ch2Past, /## 🔗 キャラクターの関係性（参照時点: 中学時代）/)
    assert.match(ch2Past, /隣のクラスの顔見知り/)
    assert.doesNotMatch(ch2Past, /毎日一緒に昼を食べる相棒/)
    assert.match(ch2Past, /白瀬（ため口）/, "呼び方も本編の『栞』ではなく初期設定であること")
    assert.doesNotMatch(ch2Past, /本編での安心感/)
    assert.match(ch2Past, /"timeline": "中学時代"/)

    // 第2話の終了時に timeline: "中学時代" で過去編内の変化を記録する
    const updReport = await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 2,
        content: JSON.stringify({
          timeline: "中学時代",
          updates: [
            {
              name: "佐伯悠真",
              changes: {
                mentalState: "図書室で初めて会話した",
                relationships: { 白瀬栞: "雨宿りで傘を貸した隣クラスの女子" },
                speech: { firstPerson: "僕", addressTerms: { 白瀬栞: "白瀬さん（丁寧語）" } },
              },
            },
          ],
        }),
      },
      ctx,
    )
    assert.match(updReport, /✅ 第2話（時間軸: 中学時代）の人物の状態を更新しました/)

    // novel_status で第2話が timelines 側の記録によって「記録済み」とみなされ、欠落警告が出ないこと
    const statusOut = await novelStatusExecute({}, ctx)
    assert.doesNotMatch(statusOut, /人物の状態の記録が無い/)
    assert.doesNotMatch(statusOut, /⚠️/)

    // 第3話（中学時代・2話目）: timeline "中学時代" の第2話の変化が引き継がれる
    const ch3Past = await novelContextExecute({ chapterNumber: 3, includePrompts: false }, ctx)
    assert.match(ch3Past, /雨宿りで傘を貸した隣クラスの女子（第2話で更新）/)
    assert.match(ch3Past, /一人称: 僕/)
    assert.match(ch3Past, /白瀬さん（丁寧語）/)
    assert.match(ch3Past, /図書室で初めて会話した/)

    // 第4話（本編現在へ復帰）: 中学時代の変化（僕・白瀬さん・傘）は一切混ざらず、本編第1話の状態から再開
    const ch4Main = await novelContextExecute({ chapterNumber: 4, includePrompts: false }, ctx)
    assert.match(ch4Main, /毎日一緒に昼を食べる相棒（第1話で更新）/)
    assert.match(ch4Main, /一人称: 俺/)
    assert.match(ch4Main, /栞（ため口）/)
    assert.match(ch4Main, /本編での安心感/)
    assert.doesNotMatch(ch4Main, /雨宿りで傘を貸した/)
    assert.doesNotMatch(ch4Main, /図書室で初めて会話した/)
  })

  test("1話内に現在シーンと過去シーンが混在する場合の全体出力と sceneId 単体出力", async (t) => {
    const ctx = makeProject(t, {
      "config.json": baseConfig(),
      "characters/profiles.md": PROFILES,
      "characters/佐伯悠真.md": CHAR_YUUMA,
      "characters/白瀬栞.md": CHAR_SHIORI,
      "characters/state.json": JSON.stringify({
        sections: {
          "chapter-001": {
            updates: [
              {
                name: "佐伯悠真",
                changes: {
                  mentalState: "文化祭準備で充実",
                  relationships: { 白瀬栞: "信頼し合う試食コンビ" },
                  speech: { addressTerms: { 白瀬栞: "栞（ため口）" } },
                },
              },
            ],
          },
        },
      }),
      "outline/chapter-002.md": "悠真と白瀬の現在と回想。",
      "scenes/chapter-002.md": `### 2.1 放課後の準備室
- [ ] **状態**：未着手
- **登場人物**：佐伯悠真、白瀬栞
- **やること**：現在の二人が弁当を食べる

### 2.2 中学の記憶
- [ ] **状態**：未着手
- **登場人物**：佐伯悠真、白瀬栞
- **参照時点**：中学時代
- **やること**：中学時代のよそよそしい出会いを思い出す
`,
    })

    // 話全体: 現在と中学時代の両方がラベル付きで出力され、ことばづかいには時点差分が付く
    const full = await novelContextExecute({ chapterNumber: 2, includePrompts: false }, ctx)
    assert.match(full, /## 🕰️ 参照時点/)
    assert.match(full, /- シーン 2\.1: 現在（本編）/)
    assert.match(full, /- シーン 2\.2: 中学時代/)
    assert.match(full, /## 🔗 キャラクターの関係性（シーン別時点）/)
    assert.match(full, /【時点: 現在（本編） — シーン 2\.1】/)
    assert.match(full, /信頼し合う試食コンビ/)
    assert.match(full, /【時点: 中学時代 — シーン 2\.2】/)
    assert.match(full, /隣のクラスの顔見知り/)
    assert.match(full, /### 時点別のことばづかい差分 — 中学時代（シーン 2\.2）/)
    assert.match(full, /\*\*佐伯悠真\*\*: 呼び方（対 白瀬栞）: 白瀬（ため口）/)
    assert.match(full, /## 🔄 登場人物の現在の状態（シーン別時点）/)

    // sceneId: "2.2" 指定時は中学時代のみに絞られる
    const sceneOnly = await novelContextExecute({ chapterNumber: 2, sceneId: "2.2", includePrompts: false }, ctx)
    assert.match(sceneOnly, /## 🔗 キャラクターの関係性（参照時点: 中学時代）/)
    assert.match(sceneOnly, /隣のクラスの顔見知り/)
    assert.doesNotMatch(sceneOnly, /信頼し合う試食コンビ/)
    assert.match(sceneOnly, /白瀬（ため口）/)
    assert.doesNotMatch(sceneOnly, /栞（ため口）/)
  })

  test("limits.relationships 超過時に非登場ペア → 片方登場ペア → 接し方補足の順で段階的省略して当話ペアを守る", () => {
    const index = buildCharacterIndex([
      { label: "A", content: "# A\n- **呼称**：A", aliases: ["A"] },
      { label: "B", content: "# B\n- **呼称**：B", aliases: ["B"] },
      { label: "C", content: "# C\n- **呼称**：C", aliases: ["C"] },
      { label: "D", content: "# D\n- **呼称**：D", aliases: ["D"] },
    ])
    const pad = "詳細な背景設定の記述。".repeat(8)
    const edges = mergeRelationships({
      basePeriod: "初期",
      states: [],
      entries: [
        { subject: "A", target: "B", period: "初期", relation: "当話のメインバディ関係", interaction: `テンポのよい軽口と連携を見せる。${pad}`, line: 1 },
        { subject: "B", target: "A", period: "初期", relation: "背中を預ける前衛と後衛", interaction: `無茶をしてフォローさせる。${pad}`, line: 2 },
        { subject: "A", target: "C", period: "初期", relation: `片方だけ登場するサブ関係。${pad}`, interaction: "たまに相談に乗る補足説明", line: 3 },
        { subject: "C", target: "D", period: "初期", relation: `両方非登場のサブキャラ同士の関係。${pad}`, interaction: "裏方で支え合う補足説明", line: 4 },
      ],
    })
    // 当話に登場するのは A と B のみ
    const ranks = new Map<string, number>([
      ["A", 0],
      ["B", 0],
    ])

    // 十分な枠があれば全ペア出る
    const all = renderRelationshipsContext({ edges, index, ranks, limit: 3000, unit: "話", chapterText: "AとB", tail: "" })
    const allLen = [...all].length
    assert.match(all, /両方非登場のサブキャラ同士の関係/)
    assert.match(all, /片方だけ登場するサブ関係/)

    // 段階1: 全量より少し狭い枠では Tier 2（C→D）だけが落ち、Tier 0（A⇄B）と Tier 1（A→C）は残る
    const dropTier2Only = renderRelationshipsContext({ edges, index, ranks, limit: allLen - 20, unit: "話", chapterText: "AとB", tail: "" })
    assert.match(dropTier2Only, /### A ⇄ B/)
    assert.match(dropTier2Only, /片方だけ登場するサブ関係/)
    assert.doesNotMatch(dropTier2Only, /両方非登場のサブキャラ同士の関係/)
    assert.ok([...dropTier2Only].length <= allLen - 20)

    // 段階2: さらに枠を絞ると Tier 1（A→C）も落ち、Tier 0（A⇄B）が接し方込みで守られる
    const medium = renderRelationshipsContext({ edges, index, ranks, limit: 420, unit: "話", chapterText: "AとB", tail: "" })
    assert.match(medium, /### A ⇄ B/)
    assert.match(medium, /当話のメインバディ関係/)
    assert.match(medium, /テンポのよい軽口と連携を見せる/)
    assert.doesNotMatch(medium, /両方非登場のサブキャラ同士の関係/)
    assert.doesNotMatch(medium, /片方だけ登場するサブ関係/)
    assert.match(medium, /一部省略/)
    assert.ok([...medium].length <= 420)

    // 段階3: さらに枠を絞ると Tier 0 の接し方補足が落ち、コアの関係・距離感だけは残る
    const tight = renderRelationshipsContext({ edges, index, ranks, limit: 220, unit: "話", chapterText: "AとB", tail: "" })
    assert.match(tight, /当話のメインバディ関係/)
    assert.match(tight, /背中を預ける前衛と後衛/)
    assert.doesNotMatch(tight, /テンポのよい軽口と連携を見せる/)
    assert.ok([...tight].length <= 220, `文字数が上限以内であること: ${[...tight].length}`)

    // 段階4: 極小枠でも上限文字数を超えず省略案内を返す
    const tiny = renderRelationshipsContext({ edges, index, ranks, limit: 70, unit: "話", chapterText: "AとB", tail: "" })
    assert.ok([...tiny].length <= 70, `極小枠でも上限以内であること: ${[...tiny].length}`)
  })

  test("novel_status は未来の参照時点・未定義の時期名・壊れた state.json timelines を事前警告する", async (t) => {
    const ctx = makeProject(t, {
      "config.json": baseConfig(),
      "characters/profiles.md": PROFILES,
      "characters/佐伯悠真.md": CHAR_YUUMA,
      "characters/白瀬栞.md": CHAR_SHIORI,
      "characters/黒田駿介.md": CHAR_KURODA,
      "outline/chapter-002.md": "- **参照時点**：第2話\n当話自身の終了時点は未来扱い。",
      "outline/chapter-003.md": "- **参照時点**：第3話の前\n当話開始時点は有効。",
      "outline/chapter-004.md": "- **参照時点**：存在しない過去時期\n未定義の時期名。",
      "scenes/chapter-003.md": "### 3.1 未来参照シーン\n- **参照時点**：第5話\n",
    })

    const status = await novelStatusExecute({}, ctx)
    assert.match(status, /outline\/chapter-002\.md:1: 参照時点「第2話の終わり時点」は第2話の執筆時点以降/)
    assert.doesNotMatch(status, /outline\/chapter-003\.md/, "当話の『第3話の前』は警告にならないこと")
    assert.match(status, /outline\/chapter-004\.md:1: 参照時点「存在しない過去時期」に対応する時期が/)
    assert.match(status, /scenes\/chapter-003\.md:2: 参照時点「第5話の終わり時点」は第3話の執筆時点以降/)

    // state.json の timelines に予約語キーや壊れた節キーが手書きされた場合は broken として検出する
    writeFileSync(
      join(ctx.projectDir, ".novel/characters/state.json"),
      JSON.stringify({
        sections: {},
        timelines: { 現在: { sections: { "chapter-1": { updates: [] } } } },
      }),
      "utf-8",
    )
    const brokenStatus = await novelStatusExecute({}, ctx)
    assert.match(brokenStatus, /state\.json の形が違います/)
  })

  test("セル内の注記・引用正規化と複数名エラー、context での警告表示、呼び方丁寧さ引き継ぎ一致、余剰枠配分、不在 sceneId 継承", async (t) => {
    const index = buildCharacterIndex([
      { label: "佐伯悠真", content: CHAR_YUUMA, aliases: ["佐伯", "悠真"] },
      { label: "白瀬栞", content: CHAR_SHIORI, aliases: ["白瀬", "栞"] },
      { label: "黒田駿介", content: CHAR_KURODA, aliases: ["黒田", "駿介", "黒田先輩"] },
    ])

    // 1. 末尾注記や引用囲みは正規化されて警告なし、1セル複数名は有向分割エラー
    const noteAndMulti = extractRelationshipsProfile(
      `## 関係性一覧
| 主体 | 相手 | 時期 | 関係・距離感 |
|---|---|---|---|
| 「佐伯悠真」 | 白瀬栞（ヒロイン） | 初期 | 正規化されて正式名一致 |
| 佐伯悠真、黒田駿介 | 白瀬栞 | 初期 | 1セル複数名は不採用 |
`,
      index,
    )
    assert.equal(noteAndMulti.entries.length, 1)
    assert.equal(noteAndMulti.entries[0].subject, "佐伯悠真")
    assert.equal(noteAndMulti.entries[0].target, "白瀬栞")
    assert.equal(noteAndMulti.issues.length, 1)
    assert.match(noteAndMulti.issues[0].message, /複数の人物が指定されています/)

    // 2. novel_context でも profiles.md のエラーを通知し、丁寧さ括弧なしの addressTerms 更新とも偽差分を起こさず一致する
    const longEvent = "文化祭の展示準備で丸一日かけて大判パネルを仕上げた記録。".repeat(4)
    const ctx = makeProject(t, {
      "config.json": baseConfig({ limits: { characterState: 280 } }),
      "characters/profiles.md": `${PROFILES.trimEnd()}\n| 佐伯悠真、黒田駿介 | 白瀬栞 | 初期 | 不正な複数名行 | - |\n`,
      "characters/佐伯悠真.md": CHAR_YUUMA,
      "characters/白瀬栞.md": CHAR_SHIORI,
      "characters/黒田駿介.md": CHAR_KURODA,
      "characters/state.json": JSON.stringify({
        sections: {
          "chapter-001": {
            updates: [
              {
                name: "佐伯悠真",
                changes: {
                  // 括弧なしで呼び方だけ「栞」に変更（シート側の丁寧さ「ため口」が引き継がれる）
                  // 黒田駿介はシートと同じ「黒田先輩」を括弧なしで記録（変化なし・偽差分が出ないこと）
                  speech: { addressTerms: { 白瀬栞: "栞", 黒田駿介: "黒田先輩" } },
                  events: [longEvent],
                },
              },
            ],
          },
        },
      }),
      "outline/chapter-002.md": "悠真と白瀬と黒田が話す。",
      "scenes/chapter-002.md": `### 2.1 現在パート
- **登場人物**：佐伯悠真、白瀬栞、黒田駿介
- **やること**：現在の準備室

### 2.2 初期回想パート
- **登場人物**：佐伯悠真、白瀬栞、黒田駿介
- **参照時点**：初期
- **やること**：出会ったばかりの頃
`,
      "outline/chapter-003.md": "- **参照時点**：中学時代\n悠真と白瀬の過去回。",
    })

    const ch2 = await novelContextExecute({ chapterNumber: 2, includePrompts: false }, ctx)
    // novel_context にも profiles.md の警告が出ること
    assert.match(ch2, /⚠️ 関係性一覧（characters\/profiles\.md:\d+）: .*複数の人物が指定されています/)
    // 基準時点（現在）では丁寧さが引き継がれた「栞（ため口）」、初期時点との差分には「白瀬（ため口）」だけが出て、黒田先輩の偽差分は出ない
    assert.match(ch2, /白瀬栞 → 栞（ため口）（第1話で変更）/)
    assert.match(ch2, /### 時点別のことばづかい差分 — 初期（本編開始前）（シーン 2\.2）\n- \*\*佐伯悠真\*\*: 呼び方（対 白瀬栞）: 白瀬（ため口）/)
    assert.doesNotMatch(ch2.split("### 時点別のことばづかい差分")[1] ?? "", /黒田駿介/)
    // 初期側は状態 0 文字のため余剰枠が現在側へ繰り越され、characterState=280（単純半割140では切れる長さ）でも longEvent が省略されず載る
    assert.ok(ch2.includes(longEvent), "空の時点の余剰枠が現在側の状態へ繰り越されること")

    // 3. 話全体に「参照時点: 中学時代」がある話で存在しない sceneId を指定しても、勝手に現在へ巻き戻らず中学時代を維持する
    const missingScene = await novelContextExecute({ chapterNumber: 3, sceneId: "3.9", includePrompts: false }, ctx)
    assert.match(missingScene, /## 🔗 キャラクターの関係性（参照時点: 中学時代）/)
    assert.match(missingScene, /隣のクラスの顔見知り/)
  })
})
