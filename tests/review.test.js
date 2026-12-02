// 総点検で見つかった問題の再発防止：受付の番号、回し直しの番号切れ、景品ファイルの読み込み、
// 景品の編集と名簿の読み込みの安全策、受付の設定・検索・放置、発表モード、キー操作、裏に回したタブ
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const h = require("./helpers");
const S = "prize-plus-v1";
test.after(h.teardown);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "prize-review-"));
const csv = (name, text) => { const f = path.join(TMP, name); fs.writeFileSync(f, text); return f; };
const prizeNames = async page => (await h.stored(page)).prizes.map(p => p.name);

test("当選者なしで外した番号の人を名簿から消しても、その番号を受付で新しい人に渡さない", async () => {
  const t = await h.open({ hash: "members", storage: {
    [S]: { prizes: h.makePrizes(3), order2: "top", wins: { 0: 1 }, drawOrder: [0], absent: [2] },
    [S + "-members"]: h.makeMembers({ 1: "A", 2: "B", 3: "C", 4: "D" }),
    [S + "-settings"]: { start: 1, capacity: 5 } } });
  const { page } = t;
  await page.click('#memBody button[data-del="2"]');
  await page.click('#memBody button[data-del="2"]');
  assert.equal((await h.stored(page, S + "-members")).members[2], undefined);
  await page.evaluate(() => location.hash = "reception");
  assert.equal(await page.textContent("#kNextNum"), "5");   // 2番は飛ばす
  await page.fill("#kName", "新しい人");
  await page.press("#kName", "Enter");
  assert.equal(await page.textContent("#kNum"), "5");
  // 番号がもうないときは満員
  await page.evaluate(() => location.hash = "reception");
  assert.equal(await page.textContent("#kNextNum"), "満員");
  assert.deepEqual(t.errors, []);
});

test("回し直しで番号が足りなくなるときは先に知らせ、上の順位を優先して抽選し、結果を出せる", async () => {
  const t = await h.open({ clock: true, reducedMotion: true, storage: { [S]: { prizes: h.makePrizes(3), people: 3 } } });
  const { page } = t;
  await h.spinOnce(page);
  assert.match(await page.textContent("#revealRank"), /^3位/);
  await page.click("#redoBtn");
  assert.match(await page.textContent("#redoText"), /3位は当選者なしになります/);
  await page.click("#doRedo");
  await page.clock.runFor(1000);
  assert.equal(await page.locator("#reveal").isHidden(), true);   // 番号が足りないので回し直さない
  assert.equal(await page.textContent("#spinBtn"), "2位を抽選！");
  await h.spinOnce(page); await h.closeReveal(page);
  await h.spinOnce(page);
  assert.match(await page.textContent("#revealRank"), /^1位/);
  assert.match(await page.textContent("#revealCount"), /番号がなくなった/);
  await page.click("#nextBtn");   // 「結果発表へ」
  await page.clock.runFor(500);
  assert.equal(await page.locator("#result").isVisible(), true);
  const cards = await page.$$eval("#result .rcard", els => els.map(e => e.querySelector(".rk").textContent + ":" + (e.querySelector(".ball-sm") ? "当選" : e.querySelector(".empty-num").getAttribute("aria-label"))));
  assert.deepEqual(cards, ["1位:当選", "2位:当選", "3位:当選者なし"]);
  await page.click("#closeResult");
  assert.equal(await page.locator("#resultBtn").isVisible(), true);
  assert.deepEqual(t.errors, []);
});

test("景品ファイル：表題の行・「1位」「1等」の順位・景品名だけの1列・セルの中の改行を正しく読む", async () => {
  const t = await h.open({ hash: "prizes" });
  const { page } = t;
  const cases = [
    ["title.csv", "景品一覧\n順位,景品名\n3,C\n1,A\n2,B\n", ["A", "B", "C"]],
    ["rank-i.csv", "1位,商品券\n2位,お米\n3位,お菓子\n", ["商品券", "お米", "お菓子"]],
    ["rank-to.csv", "2等,景品B\n1等,景品A\n", ["景品A", "景品B"]],
    ["names.csv", "テレビ\n掃除機\nお米 5kg\n", ["テレビ", "掃除機", "お米 5kg"]],
    ["name-head.csv", "景品\nお米 5kg\nテレビ\n", ["お米 5kg", "テレビ"]],
    ["space.csv", "順位,景品名\n1,\"two\nlines\"\n2,a    b\n", ["two lines", "a b"]],
  ];
  for (const [f, text, want] of cases) {
    await page.setInputFiles("#fileInput", csv(f, text));
    await page.waitForFunction(n => document.getElementById("loadMsg").textContent.includes(n), f);
    assert.deepEqual(await prizeNames(page), want, f);
  }
  assert.deepEqual(t.errors, []);
});

test("抽選の途中は、選んでおいた景品ファイルを読み込まない（当選が消えない）", async () => {
  const t = await h.open({ hash: "prizes", storage: { [S]: { prizes: h.makePrizes(5), wins: { 4: 7 }, drawOrder: [4] } } });
  const { page } = t;
  await page.setInputFiles("#fileInput", csv("new.csv", "順位,景品名\n1,X\n2,Y\n"));
  await page.waitForFunction(() => document.getElementById("loadMsg").textContent.includes("抽選の途中"));
  const st = await h.stored(page);
  assert.deepEqual(st.wins, { 4: 7 });
  assert.equal(st.prizes.length, 5);
});

test("景品名の入力中にほかのタブで景品が変わったら、ずれた景品を書き換えず、入力が終わったら一覧を作り直す", async () => {
  const t = await h.open({ hash: "prizes", storage: { [S]: { prizes: h.makePrizes(5), isDummy: false } } });
  const { page, context } = t;
  await page.fill('#prizeEdit input[data-i="2"]', "景品3（変更）");
  const other = await context.newPage();
  await other.goto(page.url());
  await other.evaluate(S => { const s = JSON.parse(localStorage.getItem(S)); s.prizes.shift(); localStorage.setItem(S, JSON.stringify(s)); }, S);
  await page.waitForTimeout(300);
  await page.press('#prizeEdit input[data-i="2"]', "Enter");
  assert.deepEqual(await prizeNames(page), ["景品2", "景品3", "景品4", "景品5"]);
  assert.match(await page.textContent("#loadMsg"), /変更しませんでした/);
  await page.waitForTimeout(100);
  assert.equal(await page.locator("#prizeEdit input").count(), 4);
  assert.deepEqual(t.errors, []);
});

test("名簿があるときの「CSVを読み込む」は、置き換えることを確かめてからファイルを選ぶ", async () => {
  const t = await h.open({ hash: "members", storage: { [S + "-members"]: h.makeMembers({ 1: "A", 2: "B", 3: "C" }) } });
  const { page } = t;
  let chosen = 0;
  page.on("filechooser", () => chosen++);
  await page.click("#rosterBtn");
  await page.waitForTimeout(200);
  assert.equal(chosen, 0);
  assert.match(await page.textContent("#rosterBtn"), /今の名簿3人を置き換えます/);
  const [fc] = await Promise.all([page.waitForEvent("filechooser"), page.click("#rosterBtn")]);
  await fc.setFiles(csv("roster.csv", "番号,名前,種別,受付時刻\n5,追加さん,名前,2026/12/02 10:05\n"));
  await page.waitForFunction(() => /置き換えました/.test(document.getElementById("rosterMsg").textContent));
  const m = (await h.stored(page, S + "-members")).members;
  assert.deepEqual(Object.keys(m), ["5"]);
  const d = new Date(m[5].at);
  assert.deepEqual([d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()], [2026, 12, 2, 10, 5]);   // 受付時刻も読み戻す
});

test("受付の設定：最初の番号を変えても最大人数が減らない。名簿の検索は全角・半角や空白の違いを同じとみなす", async () => {
  const t = await h.open({ hash: "members", storage: { [S + "-members"]: h.makeMembers({ 1: "山田 太郎", 2: "ｶﾀｶﾅ", 3: "Yamada" }) } });
  const { page } = t;
  await page.fill("#setStart", "450"); await page.press("#setStart", "Tab");
  assert.match(await page.textContent("#setRange"), /450〜500番/);
  await page.fill("#setStart", "1"); await page.press("#setStart", "Tab");
  assert.equal(await page.inputValue("#setCap"), "100");
  assert.match(await page.textContent("#setRange"), /1〜100番/);
  const rows = async q => { await page.fill("#memSearch", q); return page.$$eval("#memBody td.num", e => e.map(x => x.textContent)); };
  assert.deepEqual(await rows("山田太郎"), ["1"]);
  assert.deepEqual(await rows("カタカナ"), ["2"]);
  assert.deepEqual(await rows("ｙａｍａｄａ"), ["3"]);
  assert.deepEqual(await rows("１"), ["1"]);
});

test("受付：「別の方ですか？」の画面や入力の途中のまま60秒たつと最初に戻り、次の人に前の名前を見せない", async () => {
  const t = await h.open({ clock: true, hash: "reception", storage: { [S + "-members"]: h.makeMembers({ 1: "山田 太郎" }) } });
  const { page } = t;
  await page.fill("#kName", "山田太郎");
  await page.press("#kName", "Enter");
  assert.equal(await page.locator("#kDup").isVisible(), true);
  await page.clock.runFor(61000);
  assert.equal(await page.locator("#kForm").isVisible(), true);
  assert.equal(await page.inputValue("#kName"), "");
  await page.fill("#kName", "途中まで");
  await page.clock.runFor(61000);
  assert.equal(await page.inputValue("#kName"), "");
});

test("抽選の途中で名簿に人を足しても、参加人数（当選番号の玉の色）は変わらない", async () => {
  const t = await h.open({ hash: "members", storage: {
    [S]: { prizes: h.makePrizes(3), wins: { 0: 2 }, drawOrder: [0], people: 4, order2: "top" },
    [S + "-members"]: h.makeMembers({ 1: "A", 2: "B", 3: "C", 4: "D" }) } });
  const { page } = t;
  await page.fill("#memAddName", "追加"); await page.fill("#memAddNum", "400");
  await page.click('#memAddForm button[type="submit"]');
  assert.ok((await h.stored(page, S + "-members")).members[400]);
  assert.equal((await h.stored(page)).people, 4);
});

test("発表モード中にブラウザの「戻る」を押しても抽選画面のままで、終了後はタブで画面を移れる", async () => {
  const t = await h.open({ hash: "draw" });
  const { page } = t;
  await page.click('.tab[data-view="prizes"]');
  await page.click('.tab[data-view="draw"]');
  await page.click("#presentBtn");
  await page.goBack();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => location.hash), "#draw");
  await page.click("#presentExit");
  await page.click('.tab[data-view="prizes"]');
  await page.waitForFunction(() => document.body.classList.contains("view-prizes"));
});

test("最後の当選画面でスペースキーを押すとリザルトが出る。閉じてすぐリセットしたらリザルトは出さない", async () => {
  const t = await h.open({ clock: true, reducedMotion: true, storage: { [S]: { prizes: h.makePrizes(1), people: 5 } } });
  const { page } = t;
  await h.spinOnce(page);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Space");
  await page.clock.runFor(500);
  assert.equal(await page.locator("#result").isVisible(), true);
  await page.click("#closeResult");
  // 当選画面を Esc で閉じ、250ミリ秒以内にリセットしたとき
  await page.click("#resetBtn"); await page.click("#doReset");
  await h.spinOnce(page);
  // Esc から リセット までを、時間を進めずに続けて行う（遅い環境でも 250ミリ秒以内になるように）
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", key: "Escape", bubbles: true }));
    document.getElementById("resetBtn").click(); document.getElementById("doReset").click();
  });
  await page.clock.runFor(500);
  assert.equal(await page.locator("#result").isHidden(), true);
});

test("抽選しているタブを裏に回しても、そのタブが回転を終えて当選を書き込み、受付のタブは画面が変わらない", async () => {
  const t = await h.open({ reducedMotion: true, storage: { [S]: { prizes: h.makePrizes(5), people: 30 } } });
  const { page: A, context } = t;
  const B = await context.newPage();
  await B.goto(A.url().replace(/#.*$/, "") + "#reception");
  await B.waitForFunction(() => document.body.classList.contains("view-reception"));
  await A.click("#spinBtn");
  // 裏に回したタブのようにアニメーションを止める
  await A.evaluate(() => { window.requestAnimationFrame = () => 0; });
  await A.waitForFunction(S => Object.keys(JSON.parse(localStorage.getItem(S)).wins).length === 1, S, { timeout: 8000 });
  await B.waitForTimeout(500);
  assert.equal(await B.evaluate(() => location.hash), "#reception");
  assert.equal(await B.locator("#reveal").isHidden(), true);
  assert.equal(await A.evaluate(() => localStorage.getItem("prize-plus-v1-beat")), null);
  assert.deepEqual(t.errors, []);
});

test("景品ファイル：全角・漢数字の順位、空欄の順位（結合したセル）、「特賞」、「合計」の行、名簿のファイルを正しく扱う", async () => {
  const t = await h.open({ hash: "prizes" });
  const { page } = t;
  const cases = [
    ["fw.csv", "順位,景品名\n３位,C賞\n２位,B賞\n１位,A賞\n", ["A賞", "B賞", "C賞"]],
    ["kanji.csv", "三等,C\n二等,B\n一等,A\n", ["A", "B", "C"]],
    ["special.csv", "順位,景品名\n特賞,旅行\n1等,A\n,A2\n2等,B\n合計,3点\n", ["旅行", "A", "A2", "B"]],
  ];
  for (const [f, text, want] of cases) {
    await page.setInputFiles("#fileInput", csv(f, text));
    await page.waitForFunction(n => document.getElementById("loadMsg").textContent.includes(n), f);
    assert.deepEqual(await prizeNames(page), want, f);
  }
  await page.setInputFiles("#fileInput", csv("roster-as-prize.csv", "番号,名前\n1,A\n2,B\n"));
  await page.waitForFunction(() => /名簿のファイルのようです/.test(document.getElementById("loadMsg").textContent));
  assert.deepEqual(await prizeNames(page), ["旅行", "A", "A2", "B"]);
  assert.deepEqual(t.errors, []);
});

test("名簿のCSV：全角の番号も読み、読めなかった行は数を知らせる", async () => {
  const t = await h.open({ hash: "members" });
  const { page } = t;
  await page.setInputFiles("#rosterInput", csv("fw-roster.csv", "番号,名前\n１,山田\n2,佐藤\n３,鈴木\n600,範囲外\nあ,読めない\n"));
  await page.waitForFunction(() => /読み込みました/.test(document.getElementById("rosterMsg").textContent));
  assert.deepEqual(Object.keys((await h.stored(page, S + "-members")).members), ["1", "2", "3"]);
  assert.match(await page.textContent("#rosterMsg"), /2行あり、読み込んでいません/);
});

test("回転中の再読み込みで出した当選画面から「次を回す」と、当選画面を閉じてから回す", async () => {
  const t = await h.open({ clock: true, storage: { [S]: { prizes: h.makePrizes(3), people: 10, wins: {}, pendingSpin: { i: 2, n: 4 } } } });
  const { page } = t;
  assert.equal(await page.locator("#reveal").isVisible(), true);
  await page.click("#nextBtn");
  await page.clock.runFor(200);
  assert.equal(await page.locator("#reveal").isHidden(), true);   // 回っている間は当選画面を出さない
  assert.equal(await page.textContent("#spinBtn"), "・・・");
});

test("当選画面：長い名前と景品名でも、高さの低い画面でボタンまで収まり、「さん」が割れない", async () => {
  const LONG = "とても長い景品の名前（東京ディズニーリゾート・パートナーホテル宿泊券 ペア・朝食付き）";
  const members = {}; for (let n = 1; n <= 30; n++) members[n] = "とても長いお名前の方のフルネーム" + n;
  for (const viewport of [{ width: 1366, height: 657 }, { width: 1280, height: 609 }]) {
    const t = await h.open({ viewport, clock: true, reducedMotion: true, storage: {
      [S]: { prizes: [{ rank: 1, name: LONG }, { rank: 2, name: "景品2" }], order2: "top" }, [S + "-members"]: h.makeMembers(members) } });
    await h.spinOnce(t.page);
    const r = await t.page.evaluate(() => ({ H: innerHeight, redo: document.getElementById("redoBtn").getBoundingClientRect().bottom,
      top: document.getElementById("revealRank").getBoundingClientRect().top, san: document.querySelector("#revealWho small").getClientRects().length }));
    assert.ok(r.redo <= r.H && r.top >= 0, `${viewport.width}x${viewport.height}: ${JSON.stringify(r)}`);
    assert.equal(r.san, 1);
    await t.close();
  }
});

test("回していたタブが閉じられ、受付のタブだけが残ったときは、抽選の画面より遅れて当選を記録し、画面は切り替えない", async () => {
  const t = await h.open({ clock: true, hash: "reception", storage: { [S]: { prizes: h.makePrizes(3), people: 10, wins: {}, pendingSpin: { i: 2, n: 4, at: Date.now() - 31000 } } } });
  const { page } = t;
  await page.clock.runFor(2000);
  assert.deepEqual((await h.stored(page)).wins, {});   // 30秒をすぎても、受付の画面はまだ記録しない（抽選の画面を優先）
  await page.clock.runFor(15000);
  assert.deepEqual((await h.stored(page)).wins, { 2: 4 });
  assert.equal(await page.evaluate(() => location.hash), "#reception");
  assert.equal(await page.locator("#reveal").isHidden(), true);
  assert.deepEqual(t.errors, []);
});
