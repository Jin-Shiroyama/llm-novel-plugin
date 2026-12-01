import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { extractSpeechProfile } from "../src/core/utils.js"
import { LIMITS } from "../src/core/constants.js"
import {
  CHARACTER_PROFILE_TEMPLATE,
  CANON_CHARACTER_TEMPLATE,
  CONFIG_TEMPLATE,
} from "../src/core/templates.js"
import { novelContextExecute } from "../src/tools/context.js"
import { novelUpdateExecute } from "../src/tools/track.js"

function project(t: test.TestContext, files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "novel-speech-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, ".novel", rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return { projectDir: dir }
}

describe("ことばづかい（SpeechProfile）の抽出と後方互換", () => {
  test("未記入の雛形からは null を返し、二次創作雛形には台詞見本欄を含めない", () => {
    assert.equal(extractSpeechProfile(CHARACTER_PROFILE_TEMPLATE), null)
    assert.equal(extractSpeechProfile(CANON_CHARACTER_TEMPLATE), null)
    assert.ok(CHARACTER_PROFILE_TEMPLATE.includes("台詞見本"))
    assert.ok(!CANON_CHARACTER_TEMPLATE.includes("台詞見本"))
    assert.equal(LIMITS.speech, 3000)
    assert.equal(CONFIG_TEMPLATE.limits.speech, 3000)
  })

  test("4層項目（普段の喋り方・固定の語尾・口癖・使わない言い回し）と単一行の台詞見本を抽出する", () => {
    const sheet = `# 白瀬栞

## ことばづかい
- **一人称**：私
- **二人称**：あなた、または名字で呼ぶ
- **丁寧さの基本**：誰にでも淡々とした敬語
- **普段の喋り方**：一文は短く理路整然。感情を大げさに乗せない
- **固定の語尾・話し方**：常にです・ます調を維持（「〜ですから」）
- **口癖・決めフレーズ**：好物を食べた瞬間だけ「……ん」と小さく漏れる
- **使わない言い回し**：砕けたため口、若者言葉（「マジ」「ヤバい」）
- **台詞見本（任意・コピー禁止）**：平常「予定は予定ですから、今のうちに片づけましょう」

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 佐伯悠真 | 佐伯くん | 丁寧語 | 距離が縮まったら「悠真くん」 |
`
    const profile = extractSpeechProfile(sheet)
    assert.ok(profile)
    assert.equal(profile.firstPerson, "私")
    assert.equal(profile.secondPerson, "あなた、または名字で呼ぶ")
    assert.equal(profile.politeness, "誰にでも淡々とした敬語")
    assert.equal(profile.baseline, "一文は短く理路整然。感情を大げさに乗せない")
    assert.equal(profile.fixedStyle, "常にです・ます調を維持（「〜ですから」）")
    assert.equal(profile.catchphrases, "好物を食べた瞬間だけ「……ん」と小さく漏れる")
    assert.equal(profile.forbiddenSpeech, "砕けたため口、若者言葉（「マジ」「ヤバい」）")
    assert.equal(profile.dialogueSample, "平常「予定は予定ですから、今のうちに片づけましょう」")
    assert.equal(profile.legacySpeechNote, undefined)
    assert.deepEqual(profile.addressTerms, [{ target: "佐伯悠真", term: "佐伯くん", politeness: "丁寧語" }])
  })

  test("複数行インデントの台詞見本と ### 台詞見本 見出しの両方を抽出する", () => {
    const indented = `# アリア
## ことばづかい
- **一人称**：あたし
- **台詞見本（任意・コピー禁止）**：
  - 平常「了解、5分で片づける」
  - 焦り「待って、そこは予定外だから」
- **使わない言い回し（NG口調）**：堅苦しい敬語
`
    const p1 = extractSpeechProfile(indented)
    assert.ok(p1)
    assert.equal(p1.dialogueSample, "平常「了解、5分で片づける」\n焦り「待って、そこは予定外だから」")
    assert.equal(p1.forbiddenSpeech, "堅苦しい敬語")

    const indentedSiblings = `# リナ
## ことばづかい
  - **一人称**：あたし
  - **台詞見本（任意・コピー禁止）**：平常「了解、すぐ向かうよ」
  - **使わない言い回し**：堅苦しい敬語
`
    const pSibling = extractSpeechProfile(indentedSiblings)
    assert.ok(pSibling)
    assert.equal(pSibling.dialogueSample, "平常「了解、すぐ向かうよ」")
    assert.equal(pSibling.forbiddenSpeech, "堅苦しい敬語")

    const heading = `# セシル
## ことばづかい
- **一人称**：俺
- **固定の語尾**：なし
- **口癖**：ここぞのときだけ「悪くない」
- **NG口調**：軽いノリの略語

### 台詞見本（任意）
> 語気と文長だけを参照する
\`\`\`text
「次の区画へ移る。準備が済んだ者から前へ」
「……いや、今の判断は俺の落ち度だ」
\`\`\`

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| ガルド | 隊長 | 敬語 | そのまま |
`
    const p2 = extractSpeechProfile(heading)
    assert.ok(p2)
    assert.equal(p2.fixedStyle, "なし")
    assert.equal(p2.catchphrases, "ここぞのときだけ「悪くない」")
    assert.equal(p2.forbiddenSpeech, "軽いノリの略語")
    assert.equal(
      p2.dialogueSample,
      "「次の区画へ移る。準備が済んだ者から前へ」\n「……いや、今の判断は俺の落ち度だ」",
    )
    assert.deepEqual(p2.addressTerms, [{ target: "ガルド", term: "隊長", politeness: "敬語" }])
  })

  test("旧形式の「語尾・口調・口癖」「語尾・口調」を後方互換で読み取る", () => {
    const legacy1 = `# 天野こはる
## ことばづかい
- **一人称**：あたし
- **語尾・口調・口癖**：勢いよく感嘆符が多め。
`
    const legacy2 = `# 原作キャラ
## ことばづかい
- **一人称**：僕
- **語尾・口調**：穏やかで語尾が柔らかい。
`
    assert.equal(extractSpeechProfile(legacy1)?.legacySpeechNote, "勢いよく感嘆符が多め。")
    assert.equal(extractSpeechProfile(legacy2)?.legacySpeechNote, "穏やかで語尾が柔らかい。")
  })

  test("## ことばづかい 外の節（変化の方向・この作品での違い）やコードフェンス内の記述で上書きしない", () => {
    const sheet = `# カナタ
## 魅力とキャラ立ち
- **口癖**：頭を掻く仕草

~~~markdown
## ことばづかい
- **一人称**：ダミー
~~~

## ことばづかい
- **一人称**：俺
- **口癖・決めフレーズ**：やれやれ

## この作品での違い（原作から変える点があれば）
- **一人称**：終盤では「私」に変わる予定
- **口癖**：後半は言わなくなる
`
    const profile = extractSpeechProfile(sheet)
    assert.ok(profile)
    assert.equal(profile.firstPerson, "俺")
    assert.equal(profile.catchphrases, "やれやれ")
  })
})

describe("novel_context の 🗣️ ことばづかい 出力と state.json 連携", () => {
  test("4層と台詞見本を役割ラベル付きで抽出し、「なし」項目は省略する", async (t) => {
    const ctx = project(t, {
      "characters/白瀬栞.md": `# 白瀬栞
- **呼称**：白瀬、栞
## ことばづかい
- **一人称**：私
- **二人称**：あなた
- **丁寧さの基本**：淡々とした敬語
- **普段の喋り方**：短く理路整然と話す
- **固定の語尾・話し方**：「なし」
- **口癖・決めフレーズ**：おいしいと「……ん」と小さく漏れる
- **使わない言い回し**：特になし。
- **台詞見本（任意・コピー禁止）**：
  - 平常「予定どおり進めましょう」
  - 焦り「……少し待ってください」

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 佐伯悠真 | 佐伯くん | 丁寧語 | 仲良くなったら「悠真くん」 |
`,
      "characters/佐伯悠真.md": `# 佐伯悠真
- **呼称**：佐伯、悠真
## ことばづかい
- **一人称**：俺
- **口癖・決めフレーズ**：特になし。
- **使わない言い回し**：女性語
- **語尾・口調・口癖**：率直なツッコミ体質
`,
      "outline/chapter-001.md": "白瀬と佐伯が放課後に話す。",
    })

    const out = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctx)
    const speech = out.split("## 🗣️ ことばづかい")[1]
    assert.ok(speech, "🗣️ ことばづかい が出力されること")
    assert.match(speech, /「普段の喋り方」をベースラインに保ち/)
    assert.match(speech, /普段の喋り方: 短く理路整然と話す/)
    assert.doesNotMatch(speech, /固定の語尾・話し方（常時維持）:/)
    assert.doesNotMatch(speech, /特になし/)
    assert.match(speech, /口癖・決めフレーズ（場面限定・連発禁止）: おいしいと「……ん」と小さく漏れる/)
    assert.match(speech, /使わない言い回し（NG口調）: 女性語/)
    assert.match(speech, /台詞見本（語気とリズムのみ参照・文言の使い回し禁止）:\n  平常「予定どおり進めましょう」\n  焦り「……少し待ってください」/)
    assert.match(speech, /口調・口癖（旧形式）: 率直なツッコミ体質/)
  })

  test("state.json の politeness / baseline 更新と、addressTerms 更新時の丁寧さ保持を正しく反映する", async (t) => {
    const ctx = project(t, {
      "characters/白瀬栞.md": `# 白瀬栞
- **呼称**：白瀬、栞
## 基本情報
- **名前**：白瀬 栞
## ことばづかい
- **一人称**：私
- **丁寧さの基本**：誰にでも敬語
- **普段の喋り方**：短く淡々と話す

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 佐伯悠真 | 佐伯くん | 丁寧語 | 仲良くなったら「悠真くん」 |
| 黒田駿介 | 黒田先輩 | 敬語 | そのまま |
| 神崎蓮 | 神崎さん | 敬語 | 通り名で呼ぶ |
`,
      "characters/佐伯悠真.md": `# 佐伯悠真
- **呼称**：佐伯、悠真
## ことばづかい
- **一人称**：俺
`,
      "characters/黒田駿介.md": `# 黒田駿介
- **呼称**：黒田
## ことばづかい
- **一人称**：俺
`,
      "characters/神崎蓮.md": `# 神崎蓮
- **呼称**：神崎
## ことばづかい
- **一人称**：俺
`,
      "outline/chapter-002.md": "白瀬と佐伯と黒田と神崎が話す。",
      "outline/chapter-003.md": "白瀬と佐伯が話す。",
    })

    // 第1話: 呼び方のみ変更（括弧注記なし・引用内丸括弧→表の丁寧さを保持）、丁寧さ・普段の喋り方も更新
    const res1 = await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 1,
        content: JSON.stringify({
          updates: [
            {
              name: "栞",
              changes: {
                speech: {
                  politeness: "悠真の前では少し柔らかい丁寧語",
                  baseline: "間を置きつつ本音も混ぜる",
                  addressTerms: {
                    悠真: "悠真くん",
                    黒田: "黒田さん（少しくだけた敬語）",
                    神崎: "「影（シャドウ）」",
                  },
                },
              },
            },
          ],
        }),
      },
      ctx,
    )
    assert.match(res1, /politeness/)
    assert.match(res1, /baseline/)

    const ch2 = await novelContextExecute({ chapterNumber: 2, includePrompts: false }, ctx)
    const speech2 = ch2.split("## 🗣️ ことばづかい")[1]
    assert.match(speech2, /丁寧さ: 悠真の前では少し柔らかい丁寧語（第1話で変更）/)
    assert.match(speech2, /普段の喋り方: 間を置きつつ本音も混ぜる（第1話で変更）/)
    // 注記なしの addressTerms 更新では元の「（丁寧語）」が維持される
    assert.match(speech2, /- 佐伯悠真 → 悠真くん（丁寧語）（第1話で変更）/)
    // 注記ありの addressTerms 更新では元の「（敬語）」が重複せず置き換わる
    assert.match(speech2, /- 黒田駿介 → 黒田さん（少しくだけた敬語）（第1話で変更）/)
    // 引用符内部の丸括弧（「影（シャドウ）」）は注記ではないため元の「（敬語）」が維持される
    assert.match(speech2, /- 神崎蓮 → 「影（シャドウ）」（敬語）（第1話で変更）/)

    // 第2話: baseline を null で消すとシート元の値へ戻る
    const res2 = await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 2,
        content: JSON.stringify({
          updates: [{ name: "白瀬栞", changes: { speech: { baseline: null } } }],
        }),
      },
      ctx,
    )
    assert.match(res2, /baseline/)
    const ch3 = await novelContextExecute({ chapterNumber: 3, includePrompts: false }, ctx)
    const speech3 = ch3.split("## 🗣️ ことばづかい")[1]
    assert.match(speech3, /普段の喋り方: 短く淡々と話す/)
    assert.doesNotMatch(speech3, /間を置きつつ本音も混ぜる/)
  })

  test("4人同席の詳細プロフィールでも LIMITS.speech (3000字) に収まり省略されない", async (t) => {
    const mkSheet = (name: string, fp: string) => `# ${name}
- **呼称**：${name}
## ことばづかい
- **一人称**：${fp}
- **二人称**：あんた
- **丁寧さの基本**：仲間にはため口、目上には敬語
- **普段の喋り方**：テンポ良く短めに区切って話す。論理よりも実感を先に口にする
- **固定の語尾・話し方**：語尾に軽く「〜だぜ」が乗る
- **口癖・決めフレーズ**：驚いたときだけ「嘘だろ」と漏らす
- **使わない言い回し**：かしこまった丁寧語、長々とした説教口調
- **台詞見本（任意・コピー禁止）**：平常「ほら、先に飯にしてから考えようぜ」

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| アレン | アレン | ため口 | そのまま |
`
    const ctx = project(t, {
      "characters/アレン.md": mkSheet("アレン", "俺"),
      "characters/セラ.md": mkSheet("セラ", "私"),
      "characters/リナ.md": mkSheet("リナ", "あたし"),
      "characters/ガルド.md": mkSheet("ガルド", "わし"),
      "outline/chapter-001.md": "アレンとセラとリナとガルドが合流して相談する。",
    })
    const out = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctx)
    const speech = out.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.ok(!speech.includes("以下省略"), `枠超過しないこと:\n${speech}`)
    assert.ok(!speech.includes("枠が足りず省略"), `枠超過しないこと:\n${speech}`)
    for (const name of ["アレン", "セラ", "リナ", "ガルド"]) {
      assert.ok(speech.includes(`### ${name}`), `${name} が載ること`)
    }
  })
})
