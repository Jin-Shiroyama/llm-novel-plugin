import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { extractSpeechProfile, stripExtractedSpeechSection } from "../src/core/utils.js"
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
    assert.ok(CANON_CHARACTER_TEMPLATE.includes("## 確認・出典メモ"))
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
    assert.deepEqual(profile.addressTerms, [
      { target: "佐伯悠真", term: "佐伯くん", politeness: "丁寧語", note: "距離が縮まったら「悠真くん」" },
    ])
  })

  test("相手ごとの呼び方4列目の無変化表記は省略し、有意な使い分け条件だけを note に残す", () => {
    const sheet = `# タルタリヤ
## ことばづかい
- **一人称**：俺

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 蛍 | 蛍／お嬢ちゃん | ため口 | 二人きりでは「蛍」、公の場では「お嬢ちゃん」 |
| 鍾離 | 鍾離先生 | ため口＋敬意 | そのまま |
| スカーク | 師匠 | ため口＋畏敬 | — |
| 空 | 未対面 | 該当なし | 該当なし |
| パイモン | おチビちゃん | ため口 | （そのまま） |
| テウセル | テウセル | ため口 | [関係が変わったとき] |
| ロザリン | ロザリン \\| 淑女 | ため口 | 公私で「ロザリン \\| 淑女」を使い分ける |
`
    const profile = extractSpeechProfile(sheet)
    assert.ok(profile)
    assert.deepEqual(profile.addressTerms, [
      {
        target: "蛍",
        term: "蛍／お嬢ちゃん",
        politeness: "ため口",
        note: "二人きりでは「蛍」、公の場では「お嬢ちゃん」",
      },
      { target: "鍾離", term: "鍾離先生", politeness: "ため口＋敬意" },
      { target: "スカーク", term: "師匠", politeness: "ため口＋畏敬" },
      { target: "空", term: "未対面", politeness: "該当なし" },
      { target: "パイモン", term: "おチビちゃん", politeness: "ため口" },
      { target: "テウセル", term: "テウセル", politeness: "ため口" },
      {
        target: "ロザリン",
        term: "ロザリン | 淑女",
        politeness: "ため口",
        note: "公私で「ロザリン | 淑女」を使い分ける",
      },
    ])

    // 丁寧さ列を省いた3列表（「| 相手 | 呼び方 | 変わるとき |」）および #### 下位見出しによる複数表も認識し、自由文後の無関係な表は拾わない
    const multiTables = `# フィッシュル
## ことばづかい（口調設定）
- **一人称**：わたくし
### 相手ごとの呼び方

#### 相棒
| 相手 | 呼び方 | 変わるとき |
|---|---|---|
| オズ | オズ | 素に戻ると少し頼りにする |

#### 仲間たち
| 相手 | 呼び方 | 変わるとき |
|---|---|---|
| 旅人 | 貴女 | （ナシ） |

自由文のメモを挟んだあとの別用途の表は呼び方として拾わない。

| スキル名 | 属性 | 備考 |
|---|---|---|
| 夜巡りの翼 | 雷 | 召喚 |

## この作品での違い
- **一人称**：素に戻ると「私」になる場面を増やす
`
    const parsedMulti = extractSpeechProfile(multiTables)
    assert.equal(parsedMulti?.firstPerson, "わたくし", "括弧付き見出しでも節境界が守られること")
    assert.deepEqual(parsedMulti?.addressTerms, [
      { target: "オズ", term: "オズ", note: "素に戻ると少し頼りにする" },
      { target: "旅人", term: "貴女" },
    ])
  })

  test("複数行インデントの台詞見本と ### 台詞見本 見出しの両方を抽出する", () => {
    const indented = `# アリア
## ことばづかい
- **一人称**：あたし
- **丁寧さ**：仲間にはため口
- **普段の話し方**：短くテンポよく話す
- **台詞見本（任意・コピー禁止）**：
  - 平常「了解、5分で片づける」
  - 焦り「待って、そこは予定外だから」
- **使わない言い回し（NG口調）**：堅苦しい敬語
`
    const p1 = extractSpeechProfile(indented)
    assert.ok(p1)
    assert.equal(p1.politeness, "仲間にはため口")
    assert.equal(p1.baseline, "短くテンポよく話す")
    assert.equal(p1.dialogueSample, "平常「了解、5分で片づける」\n焦り「待って、そこは予定外だから」")
    assert.equal(p1.forbiddenSpeech, "堅苦しい敬語")

    const indentedSiblings = `# リナ
## ことばづかい
  - **一人称**：あたし
  - **台詞見本（任意・コピー禁止）**：平常「了解、すぐ向かうよ」
  - **備考**：同インデントの未対応欄は台詞見本に吸い込まない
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

    // ## 👤 登場人物 向け除去: 定型項目は除き、定型外の自由記述行があれば「## ことばづかい（補足）」として保持する
    const withCustomNote = `${sheet}\n## ことばづかい\n- **一人称**：俺\n※無線越しだと少し早口になる\n`
    const stripped = stripExtractedSpeechSection(withCustomNote)
    assert.ok(!stripped.includes("- **一人称**：俺"), "定型のことばづかい項目は除去されること")
    assert.ok(stripped.includes("## ことばづかい（補足）\n※無線越しだと少し早口になる"), "定型外の自由記述行は失われないこと")
    assert.ok(stripped.includes("## この作品での違い"), "別節の内容はすべて残ること")

    // NG口調や普段の喋り方をインデント付き複数行箇条書き（Prettier等の空行入りloose list含む）で書いた場合も、否定ラベルが剥がれて「ことばづかい（補足）」へ逆転流出せず正しく抽出される
    const multiLineNg = `# タルタリヤ
## ことばづかい
- **一人称**：俺
- **普段の喋り方**：
  - 明るく爽やかな現代青年口調
  - 議論では簡潔で論理的
- **使わない言い回し**：

  - 粗野な不良口調（「〜だぜ」「お前」）

  - 古風な武士調（「〜である」「貴様」）
`
    const parsedNg = extractSpeechProfile(multiLineNg)
    assert.equal(parsedNg?.baseline, "明るく爽やかな現代青年口調 ／ 議論では簡潔で論理的")
    assert.equal(parsedNg?.forbiddenSpeech, "粗野な不良口調（「〜だぜ」「お前」） ／ 古風な武士調（「〜である」「貴様」）")
    const strippedNg = stripExtractedSpeechSection(multiLineNg)
    assert.ok(!strippedNg.includes("〜だぜ"), "NG口調の子箇条書きが否定見出し無しで残らないこと")
    assert.ok(!strippedNg.includes("ことばづかい（補足）"), "全項目抽出済みなら補足節が出ないこと")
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
    assert.match(speech, /- 佐伯悠真 → 佐伯くん（丁寧語）［変わるとき: 仲良くなったら「悠真くん」］/)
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
    // 第2話では state.json 更新済みの旧呼び方「佐伯くん」や旧丁寧さ「誰にでも敬語」が ## 👤 登場人物 側にも残らず矛盾しないこと
    assert.doesNotMatch(ch2, /佐伯くん/, "旧呼び方が ## 👤 登場人物 側に二重掲載されないこと")
    assert.doesNotMatch(ch2, /誰にでも敬語/, "上書き済みの旧丁寧さが ## 👤 登場人物 側に残らないこと")
    // 注記なしの addressTerms 更新では元の「（丁寧語）」が維持され、シート側の旧4列目は自動で消える
    assert.match(speech2, /- 佐伯悠真 → 悠真くん（丁寧語）（第1話で変更）(?:\n|$)/)
    assert.doesNotMatch(speech2, /仲良くなったら「悠真くん」/)
    // 注記ありの addressTerms 更新では元の「（敬語）」が重複せず置き換わる
    assert.match(speech2, /- 黒田駿介 → 黒田さん（少しくだけた敬語）（第1話で変更）/)
    // 引用符内部の丸括弧（「影（シャドウ）」）は注記ではないため元の「（敬語）」が維持され、旧4列目は消える
    assert.match(speech2, /- 神崎蓮 → 「影（シャドウ）」（敬語）（第1話で変更）(?:\n|$)/)
    assert.doesNotMatch(speech2, /通り名で呼ぶ/)

    // 第2話: baseline と 悠真 の呼び方上書きを null で消すとシート元の値・4列目が戻る
    const res2 = await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 2,
        content: JSON.stringify({
          updates: [
            {
              name: "白瀬栞",
              changes: { speech: { baseline: null, addressTerms: { 佐伯悠真: null } } },
            },
          ],
        }),
      },
      ctx,
    )
    assert.match(res2, /baseline/)
    const ch3 = await novelContextExecute({ chapterNumber: 3, includePrompts: false }, ctx)
    const speech3 = ch3.split("## 🗣️ ことばづかい")[1]
    assert.match(speech3, /普段の喋り方: 短く淡々と話す/)
    assert.doesNotMatch(speech3, /間を置きつつ本音も混ぜる/)
    assert.match(speech3, /- 佐伯悠真 → 佐伯くん（丁寧語）［変わるとき: 仲良くなったら「悠真くん」］/)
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

  test("呼び方行は当話・前話末尾に出る相手を先頭に並べ、枠超過時は低優先項目から段階的に削ってNG口調と登場相手を守る", async (t) => {
    const tartagliaSheet = `# タルタリヤ
- **呼称**：タルタリヤ、公子
## ことばづかい
- **一人称**：俺
- **二人称**：君
- **丁寧さの基本**：整った標準語ベースのタメ口。女皇アナスターシャにのみ敬語
- **普段の喋り方**：明るく爽やかで率直な青年口調。簡潔で筋の通った言い回し
- **口癖・決めフレーズ**：会話の潤滑油としての軽い笑い（「ハハッ」）と軽快なツッコミ（「おいおい」）
- **使わない言い回し**：粗野な「〜だぜ」「お前」、古風な「〜であろう」、チャラい「マジで」
- **台詞見本（任意・コピー禁止）**：平常「そっちの段取りはもう済ませてあるよ、安心してくれ」

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 鍾離 | 鍾離先生 | ため口＋敬意 | 岩神の正体を知った後も変わらない呼びかけを続ける |
| テウセル | テウセル | ため口 | 末弟として常に柔らかく接し執行官の顔は徹底して隠す |
| スカーク | 師匠 | ため口＋畏敬 | 深淵で鍛えられた武の師として再び挑みたい相手 |
| 蛍 | 蛍／お嬢ちゃん | ため口・親しみ | 二人きりでは「蛍」、公の場では「お嬢ちゃん」を使い分ける |
| 氷の女皇 | 陛下 | 敬語 | 唯一の敬語対象として話題時も尊敬語を混ぜる |
`
    const hotaruSheet = `# 蛍
- **呼称**：蛍
## ことばづかい
- **一人称**：私
- **普段の喋り方**：落ち着いた素直な口調
`
    // 1. 枠に余裕があるとき: 登場相手（蛍・シート未登録だがプロット言及の氷の女皇）が先頭に並び、非登場相手も残る
    const ctxWide = project(t, {
      "config.json": JSON.stringify({
        title: "雪国の約束",
        genre: "ファンタジー",
        limits: { speech: 3000 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/タルタリヤ.md": tartagliaSheet,
      "characters/蛍.md": hotaruSheet,
      "outline/chapter-001.md": "タルタリヤと蛍が、氷の女皇の遠征について話し合う。",
    })
    const outWide = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctxWide)
    const speechWide = outWide.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    const idxHotaru = speechWide.indexOf("- 蛍 →")
    const idxTsaritsa = speechWide.indexOf("- 氷の女皇 →")
    const idxZhongli = speechWide.indexOf("- 鍾離 →")
    assert.ok(idxHotaru > 0 && idxTsaritsa > 0 && idxZhongli > 0, "全相手の呼び方が載ること")
    assert.ok(idxHotaru < idxZhongli && idxTsaritsa < idxZhongli, "登場相手（蛍・氷の女皇）が非登場相手（鍾離）より先に並ぶこと")
    assert.ok(!speechWide.includes("一部省略"), "枠内なら省略注記が出ないこと")

    // 2. 枠をやや絞ったとき（375字）: 非登場相手と4列目補足だけで収まり、台詞見本・NG口調・登場相手の呼び方は残る
    const ctxStage12 = project(t, {
      "config.json": JSON.stringify({
        title: "雪国の約束",
        genre: "ファンタジー",
        limits: { speech: 375 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/タルタリヤ.md": tartagliaSheet,
      "characters/蛍.md": hotaruSheet,
      "outline/chapter-001.md": "タルタリヤと蛍が、氷の女皇の遠征について話し合う。",
    })
    const outStage12 = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctxStage12)
    const speechStage12 = outStage12.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.ok(!speechStage12.includes("- 鍾離 →"), "非登場相手（鍾離）が先に削られること")
    assert.ok(!speechStage12.includes("- テウセル →"), "非登場相手（テウセル）が先に削られること")
    assert.ok(!speechStage12.includes("- スカーク →"), "非登場相手（スカーク）が先に削られること")
    assert.ok(!speechStage12.includes("［変わるとき: 唯一の敬語対象として"), "枠不足で4列目補足が削られること")
    assert.ok(speechStage12.includes("台詞見本（語気とリズムのみ参照"), "Pass 1〜2 で収まれば台詞見本が残ること")
    assert.ok(speechStage12.includes("使わない言い回し（NG口調）: 粗野な"), "NG口調が保護されること")
    assert.ok(speechStage12.includes("- 蛍 → 蛍／お嬢ちゃん"), "登場相手（蛍）の呼び方が保護されること")
    assert.ok(speechStage12.includes("- 氷の女皇 → 陛下"), "プロット言及の相手（氷の女皇）の呼び方が保護されること")
    assert.match(speechStage12, /枠に収めるため低優先項目を一部省略: 非登場相手の呼び方、呼び方の4列目補足/)

    // 3. さらに枠を絞ったとき（230字）: 台詞見本・口癖も削られ、なおNG口調と登場相手の呼び方は最後まで残る
    const ctxStage34 = project(t, {
      "config.json": JSON.stringify({
        title: "雪国の約束",
        genre: "ファンタジー",
        limits: { speech: 230 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/タルタリヤ.md": tartagliaSheet,
      "characters/蛍.md": hotaruSheet,
      "outline/chapter-001.md": "タルタリヤと蛍が、氷の女皇の遠征について話し合う。",
    })
    const outStage34 = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctxStage34)
    const speechStage34 = outStage34.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.ok(!speechStage34.includes("台詞見本（語気とリズムのみ参照"), "Pass 3 で台詞見本が削られること")
    assert.ok(!speechStage34.includes("口癖・決めフレーズ（場面限定・連発禁止）"), "Pass 4 で口癖が削られること")
    assert.ok(speechStage34.includes("使わない言い回し（NG口調）: 粗野な"), "NG口調が最後まで保護されること")
    assert.ok(speechStage34.includes("- 蛍 → 蛍／お嬢ちゃん"), "登場相手（蛍）の呼び方が最後まで保護されること")
    assert.ok(speechStage34.includes("- 氷の女皇 → 陛下"), "登場相手（氷の女皇）の呼び方が最後まで保護されること")
    assert.match(speechStage34, /非登場相手の呼び方、呼び方の4列目補足、台詞見本、口癖/)

    // 4. 極端に狭い枠（80字）でも Pass 5 フォールバックで安全に末尾省略される
    const ctxStage5 = project(t, {
      "config.json": JSON.stringify({
        title: "雪国の約束",
        genre: "ファンタジー",
        limits: { speech: 80 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/タルタリヤ.md": tartagliaSheet,
      "characters/蛍.md": hotaruSheet,
      "outline/chapter-001.md": "タルタリヤと蛍が、氷の女皇の遠征について話し合う。",
    })
    const outStage5 = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctxStage5)
    const speechStage5 = outStage5.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.match(speechStage5, /以下省略/)
  })

  test("枠超過時は下位ランク（前話末尾のみ等）の低優先項目から先に削り、視点キャラの補足を優先保護する", async (t) => {
    const mkRich = (name: string, note: string) => `# ${name}
- **呼称**：${name}
## ことばづかい
- **一人称**：俺
- **普段の喋り方**：率直な口調

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 共通相手 | 共通相手 | ため口 | ${note} |
`
    const ctx = project(t, {
      "config.json": JSON.stringify({
        title: "優先度検証",
        genre: "ファンタジー",
        defaultPovCharacter: "主人公",
        limits: { speech: 115 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/主人公.md": mkRich("主人公", "視点キャラ側の重要な使い分け条件"),
      "characters/脇役.md": mkRich("脇役", "前話末尾にしか出ていない脇役の補足メモ"),
      "chapters/chapter-001.md": "# 第1話\n脇役が別れを告げて去った。\n",
      "outline/chapter-002.md": "主人公と共通相手が会議する。",
    })
    const out = await novelContextExecute({ chapterNumber: 2, includePrompts: false }, ctx)
    const speech = out.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.ok(speech.includes("［変わるとき: 視点キャラ側の重要な使い分け条件］"), "上位ランク（視点キャラ）の4列目補足が残ること")
    assert.ok(!speech.includes("［変わるとき: 前話末尾にしか出ていない脇役の補足メモ］"), "下位ランク（前話末尾のみ）の4列目補足から先に削られること")
  })

  test("複合相手欄・登録1文字相手・曖昧姓の登場判定、未登録1文字相手の普通名詞誤一致防止、同一相手複数行の統合、単一人物の極小枠保護", async (t) => {
    const ctx = project(t, {
      "config.json": JSON.stringify({
        title: "境界ケース検証",
        genre: "ファンタジー",
        limits: { speech: 205 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/タルタリヤ.md": `# タルタリヤ
- **呼称**：タルタリヤ
## ことばづかい
- **一人称**：俺
- **普段の喋り方**：爽やかで率直な青年口調

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| 空 | 未対面 | 該当なし | 未登録1文字は「夜空」「空気」で誤登場扱いしない |
| 未登場の遠縁 | おじさん | ため口 | 盆暮れのみ |
| 佐伯 | 佐伯 | ため口 | 共通姓の候補が登場していれば残す |
| 同僚執行官（アルレッキーノ・サンドローネ等） | 呼び捨て | ため口 | 公務では役職名 |
| 旅人 | 旅人 | ため口 | 公の場 |
| 蛍 | お嬢ちゃん | ため口 | 日常 |
`,
      "characters/蛍.md": `# 蛍
- **呼称**：蛍、旅人
`,
      "characters/佐伯悠真.md": `# 佐伯悠真
- **呼称**：佐伯、悠真
`,
      "characters/佐伯美咲.md": `# 佐伯美咲
- **呼称**：佐伯、美咲
`,
      "outline/chapter-001.md": "冷たい夜空の下、タルタリヤが蛍や悠真、サンドローネと話す。",
      "outline/chapter-002.md": "タルタリヤと蛍が話す。",
    })

    // 第1話: 「夜空」が出ても未登録1文字の「空」は誤って登場扱いにならず削られ、登録1文字「蛍」・共通姓「佐伯」・複合セル「サンドローネ」は残る
    const ch1 = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctx)
    const speech1 = ch1.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.ok(!speech1.includes("- 空 →"), `「夜空」で未登録1文字の「空」が登場扱いにならないこと:\n${speech1}`)
    assert.ok(!speech1.includes("- 未登場の遠縁 →"), "非登場相手が先に削られること")
    assert.ok(speech1.includes("- 蛍 →"), "シート登録済み1文字相手（蛍）は登場扱いで残ること")
    assert.ok(speech1.includes("- 佐伯 → 佐伯"), "候補（佐伯悠真）が登場している共通姓の相手は残ること")
    assert.ok(
      speech1.includes("- 同僚執行官（アルレッキーノ・サンドローネ等） → 呼び捨て"),
      "複合相手セルも要素一致で登場扱いになり残ること",
    )

    // state.json で1行目と同じ「旅人」へ一本化した場合でも、複数行統合と同時に旧4列目が消え変更印が付く
    await novelUpdateExecute(
      {
        action: "character-state",
        chapterNumber: 1,
        content: JSON.stringify({
          updates: [{ name: "タルタリヤ", changes: { speech: { addressTerms: { 蛍: "旅人" } } } }],
        }),
      },
      ctx,
    )
    const ch2 = await novelContextExecute({ chapterNumber: 2, includePrompts: false }, ctx)
    const speech2 = ch2.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    const hotaruMatches = speech2.match(/- 蛍 →/g) ?? []
    assert.equal(hotaruMatches.length, 1, `同一人物行が1行に統合されること:\n${speech2}`)
    assert.match(speech2, /- 蛍 → 旅人（ため口）（第1話で変更）(?:\n|$)/)
    assert.doesNotMatch(speech2, /［公の場］/)

    // 低優先項目しか持たない脇役が Pass 1〜4 で全項目削られた場合、空の「### 脇役」見出しを残さない
    const ctxEmptyAfterTrim = project(t, {
      "config.json": JSON.stringify({
        title: "空見出し防止検証",
        genre: "ファンタジー",
        limits: { speech: 40 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/主人公.md": `# 主人公
- **呼称**：主人公
## ことばづかい
- **一人称**：俺
- **普段の喋り方**：率直な口調
`,
      "characters/脇役.md": `# 脇役
- **呼称**：脇役
## ことばづかい
- **口癖**：やれやれ、困ったものだ
`,
      "outline/chapter-001.md": "主人公と脇役が歩く。",
    })
    const outEmptyAfterTrim = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctxEmptyAfterTrim)
    const speechTrimmed = outEmptyAfterTrim.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.ok(!speechTrimmed.includes("### 脇役"), `全項目省略された脇役の空見出しが残らないこと:\n${speechTrimmed}`)
    assert.match(speechTrimmed, /\*\*主人公\*\* — 一人称: 俺/)

    // 単一人物かつ極小枠（8字）でも **タルタリヤ** の太字プレフィックスが途中で欠けない
    const ctxTiny = project(t, {
      "config.json": JSON.stringify({
        title: "極小枠検証",
        genre: "ファンタジー",
        limits: { speech: 8 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "characters/タルタリヤ.md": `# タルタリヤ
- **呼称**：タルタリヤ
## ことばづかい
- **一人称**：俺
- **普段の喋り方**：爽やかな口調
`,
      "outline/chapter-001.md": "タルタリヤが歩く。",
    })
    const outTiny = await novelContextExecute({ chapterNumber: 1, includePrompts: false }, ctxTiny)
    const speechTiny = outTiny.split("## 🗣️ ことばづかい")[1].split(/\n## /)[0]
    assert.match(speechTiny, /\*\*タルタリヤ\*\* — /)
  })
})

describe("novel_status のキャラシート・ことばづかい診断（4項目）", () => {
  test("同名重複・canonの台詞見本・確認日や出典メモ混入・肥大化を警告し、適正な分離や要確認単独は警告しない", async (t) => {
    const { novelStatusExecute } = await import("../src/tools/status.js")
    const longLine = "明るく爽やかで率直な青年口調を基本とし、相手との距離感に応じて柔らかな語尾を使い分ける。".repeat(25)
    const ctx = project(t, {
      "config.json": JSON.stringify({
        title: "雪国の約束",
        genre: "ファンタジー",
        sourceWork: "原神",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "canon/overview.md": "# 原作と扱い方\n\n## 原作\n- **作品名**：原神\n",
      "canon/characters/タルタリヤ.md": `# タルタリヤ
- **呼称**：タルタリヤ、公子
## ことばづかい
- **一人称**：俺（2026-12-01 書き手確認・原作セリフ照合済み）
- **普段の喋り方**：${longLine}
- **台詞見本（任意・コピー禁止）**：平常「やあ、相棒」

### 相手ごとの呼び方
| 相手 | 呼び方 | 丁寧さ | 変わるとき |
|---|---|---|---|
| スカーク | 師匠 | ため口 | 敬う（出どころ：HoYoLAB・二次Wiki確認） |
`,
      // characters/ 側にも同名があり、ことばづかいは未記入 → canon/ 側へフォールバックする重複ケース
      "characters/タルタリヤ.md": `# タルタリヤ
- **呼称**：タルタリヤ、公子
## 補足
この作品では蛍との距離が近い。
`,
      // 正常な原作キャラシート（確認・出典メモは末尾の別節へ分離、ことばづかい内の要確認フラグ単独は許容）
      "canon/characters/蛍.md": `# 蛍
- **呼称**：蛍
## ことばづかい
- **一人称**：私（要確認）
- **普段の喋り方**：落ち着いた素直な口調

## 確認・出典メモ（任意）
- 2026-12-01 書き手確認（出どころ：公式プロフィール・二次Wiki確認）
`,
      // 通常キャラの台詞見本は警告対象外
      "characters/オリ主.md": `# オリ主
- **呼称**：オリ主
## ことばづかい
- **一人称**：僕
- **台詞見本**：平常「それは助かるよ」
`,
    })

    const status = await novelStatusExecute({}, ctx)
    assert.match(status, /人物シートの重複: 「タルタリヤ」が characters\/タルタリヤ\.md と canon\/characters\/タルタリヤ\.md の両方にあります/)
    assert.match(status, /canon\/characters\/タルタリヤ\.md を使用（characters\/ 側が未記入のためフォールバック）/)
    assert.match(status, /canon\/characters\/タルタリヤ\.md: 原作キャラの資料に「台詞見本」があります/)
    assert.match(status, /canon\/characters\/タルタリヤ\.md: 「## ことばづかい」に確認日・出典メモが含まれています/)
    assert.match(status, /canon\/characters\/タルタリヤ\.md: 「## ことばづかい」が長めです/)

    // 正常シート（蛍・オリ主）には誤警告が出ないこと
    assert.doesNotMatch(status, /canon\/characters\/蛍\.md: 「## ことばづかい」に確認日・出典メモ/)
    assert.doesNotMatch(status, /canon\/characters\/蛍\.md: 原作キャラの資料に「台詞見本」/)
    assert.doesNotMatch(status, /characters\/オリ主\.md: 原作キャラの資料に「台詞見本」/)
  })
})
