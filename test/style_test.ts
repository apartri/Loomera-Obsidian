// Tests for the "mimic KOReader style" rendering. Pure functions.
import { renderBlock, styleQuote } from "../src/markdown";
import type { ServerHighlight } from "../src/types";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { c ? pass++ : (fail++, console.log("  FAIL:", m)); };

function hl(o: Partial<ServerHighlight>): ServerHighlight {
  return { id: "", kind: "highlight", text: "the quote", note: "", color: "orange", drawer: "lighten",
    chapter: "", page: "", pageno: 7, pos0: "P0", pos1: "P1", datetime: "2026-01-01 00:00:00", updated: "", ...o };
}

// styleQuote per drawer
ok(styleQuote("x", "orange", "lighten") === '<mark style="background-color:rgba(255,145,0,0.4)">x</mark>', "lighten orange");
ok(styleQuote("x", "yellow", "") === '<mark style="background-color:rgba(255,214,0,0.4)">x</mark>', "default drawer -> lighten");
ok(styleQuote("x", "green", "underscore").startsWith('<span style="border-bottom:0.14em solid rgb(76,175,80)'), "underscore -> underline");
ok(styleQuote("x", "red", "strikeout").includes("line-through"), "strikeout -> line-through");
ok(styleQuote("x", "blue", "invert") === '<mark style="background-color:rgb(33,150,243);color:#fff">x</mark>', "invert");
ok(styleQuote("x", "weirdcolor", "lighten").includes("255,214,0"), "unknown color -> yellow fallback");
// multi-paragraph: each wrapped, blank line preserved
{
  const r = styleQuote("para1\n\npara2", "gray", "lighten");
  ok(r === '<mark style="background-color:rgba(150,150,150,0.4)">para1</mark>\n\n<mark style="background-color:rgba(150,150,150,0.4)">para2</mark>', "multi-paragraph wraps each");
}

// renderBlock: mimicStyle on wraps the quote; marker still carries c/d unchanged
{
  const h = hl({ text: "highlighted sentence", color: "orange", drawer: "lighten" });
  const withStyle = renderBlock(h, "anc", false, [], false, true);
  ok(withStyle.includes('<mark style="background-color:rgba(255,145,0,0.4)">highlighted sentence</mark>'), "renderBlock styles the quote");
  ok(withStyle.includes('"c":"orange","d":"lighten"'), "marker keeps raw c/d (re-styleable later)");
  const noStyle = renderBlock(h, "anc", false, [], false, false);
  ok(!noStyle.includes("<mark"), "renderBlock plain when mimicStyle off");
  ok(noStyle.includes("highlighted sentence"), "plain quote present");
}

// bookmarks are never styled
{
  const bm = hl({ kind: "bookmark", color: "", drawer: "", pos0: "", pos1: "", text: "in Chapter 1" });
  ok(!renderBlock(bm, "anc", false, [], false, true).includes("<mark"), "bookmark not styled");
}

// autolink + style: the [[link]] survives inside the mark
{
  const h = hl({ text: "about Kant and stuff", color: "purple", drawer: "lighten" });
  const patterns = (require("../src/markdown") as any).buildTermPatterns(["Kant"], 4);
  const out = renderBlock(h, "anc", false, patterns, true, true);
  ok(out.includes("<mark") && out.includes("[[Kant]]"), "wikilink preserved inside styled mark");
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
