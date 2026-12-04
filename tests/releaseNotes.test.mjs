// Render real Markdown through the update component and check its output boundary.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("release notes render supported formatting without active content", async () => {
  const server = await createServer({
    configFile: false, logLevel: "silent", appType: "custom",
    server: { middlewareMode: true, watch: { ignored: ["**"] } },
  });
  try {
    const { ReleaseNotes } = await server.ssrLoadModule("/src/components/overlay/ReleaseNotes.tsx");
    const render = notes => renderToStaticMarkup(createElement(ReleaseNotes, { notes }));
    const output = render("## Changes\n\n* [**feature**] - Added *search* and `code`.\n\n" +
      "[unsafe](javascript:alert(1)) [safe](https://example.com) ![image](https://example.com/track.png)\n\n" +
      "<script>alert('unsafe')</script>\n\n<img src=x onerror=alert(1)>");
    assert.match(output, /<h4>Changes<\/h4>/);
    assert.match(output, /<ul><li>\[<strong>feature<\/strong>\] - Added <em>search<\/em> and <code>code<\/code>\.<\/li><\/ul>/);
    assert.match(output, /unsafe safe/);
    assert.doesNotMatch(output, /<(?:a|img|script)\b|(?:href|src|onerror)=/i);
    assert.doesNotMatch(output, /javascript:|example\.com/);
    assert.match(render("a".repeat(32_001)), /Release notes truncated\./);
    assert.match(render("> [!NOTE]\n> Restart required.\n\n---"), /<blockquote><p>\[!NOTE\]\nRestart required\.<\/p><\/blockquote><hr\/>/);
  } finally {
    await server.close();
  }
});
