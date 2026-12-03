// Render only approved Markdown tokens as React elements; never interpret HTML or URLs.
import { Fragment, useMemo, type ReactNode } from "react";
import { marked, type Token, type Tokens } from "marked";

const MAX_NOTES_LENGTH = 32_000;
const MAX_DEPTH = 16;

type SupportedToken = Tokens.Heading | Tokens.Paragraph | Tokens.Text | Tokens.Strong | Tokens.Em |
  Tokens.List | Tokens.Link | Tokens.Codespan | Tokens.Code | Tokens.Escape | Tokens.Br |
  Tokens.Space | Tokens.HTML | Tokens.Image | Tokens.Blockquote | Tokens.Hr;

function renderTokens(tokens: Token[], depth = 0): ReactNode {
  if (depth >= MAX_DEPTH) return null;
  return tokens.map((raw, index) => {
    const token = raw as SupportedToken;
    const children = (nested: Token[]) => renderTokens(nested, depth + 1);
    switch (token.type) {
      case "heading": return <h4 key={index}>{children(token.tokens)}</h4>;
      case "paragraph": return <p key={index}>{children(token.tokens)}</p>;
      case "strong": return <strong key={index}>{children(token.tokens)}</strong>;
      case "em": return <em key={index}>{children(token.tokens)}</em>;
      case "link": return <Fragment key={index}>{children(token.tokens)}</Fragment>;
      case "text": return <Fragment key={index}>{token.tokens ? children(token.tokens) : token.text}</Fragment>;
      case "escape": return <Fragment key={index}>{token.text}</Fragment>;
      case "codespan": return <code key={index}>{token.text}</code>;
      case "code": return <pre key={index}><code>{token.text}</code></pre>;
      case "br": return <br key={index} />;
      // GitHub notes often use quotes for callouts; keep their text instead of dropping it.
      case "blockquote": return <blockquote key={index}>{children(token.tokens)}</blockquote>;
      case "hr": return <hr key={index} />;
      case "list": {
        const items = token.items.map((item, itemIndex) => <li key={itemIndex}>{children(item.tokens)}</li>);
        return token.ordered ? <ol key={index} start={typeof token.start === "number" ? token.start : undefined}>{items}</ol>
          : <ul key={index}>{items}</ul>;
      }
      // Images, HTML and unsupported token types are intentionally omitted.
      default: return null;
    }
  });
}

export function ReleaseNotes({ notes }: { notes: string }) {
  const content = useMemo(() => {
    const limited = notes.slice(0, MAX_NOTES_LENGTH);
    try {
      return renderTokens(marked.lexer(limited, { gfm: false }));
    } catch {
      return <p>{limited}</p>;
    }
  }, [notes]);
  return <div className="release-notes-content">
    {content}
    {notes.length > MAX_NOTES_LENGTH && <p>Release notes truncated.</p>}
  </div>;
}
