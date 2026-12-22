import React from "react";

export type InlineToken =
  | { type: "text"; value: string }
  | { type: "bold"; value: string }
  | { type: "italic"; value: string }
  | { type: "code"; value: string }
  | { type: "citation"; value: string };

export type MarkdownBlock =
  | { type: "heading"; level: number; content: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "paragraph"; lines: string[] };

const INLINE_PATTERN =
  /(`[^`\n]+`|\*\*(?=\S)(?:[^*\n]|\*(?!\*))+?(?<=\S)\*\*|\*(?=\S)[^*\n]+?(?<=\S)\*|\[B0[A-Z0-9]{8}\])/g;

export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  INLINE_PATTERN.lastIndex = 0;

  while ((match = INLINE_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", value: text.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push({ type: "bold", value: raw.slice(2, -2) });
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      tokens.push({ type: "italic", value: raw.slice(1, -1) });
    } else if (raw.startsWith("[B0") && raw.endsWith("]")) {
      tokens.push({ type: "citation", value: raw });
    } else {
      tokens.push({ type: "text", value: raw });
    }
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: "text", value: text.slice(lastIndex) });
  }
  return tokens;
}

export function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        content: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const ulMatch = lines[i].trim().match(/^[-*•]\s+(.+)$/);
        if (!ulMatch) break;
        items.push(ulMatch[1].trim());
        i += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const olMatch = lines[i].trim().match(/^\d+\.\s+(.+)$/);
        if (!olMatch) break;
        items.push(olMatch[1].trim());
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^#{1,4}\s+/.test(cur) ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", lines: paraLines });
    }
  }

  return blocks;
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const tokens = parseInlineTokens(text);
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.type) {
      case "code":
        return (
          <code key={key} className="md-code">
            {token.value}
          </code>
        );
      case "bold":
        return <strong key={key}>{renderInline(token.value, `${key}-b`)}</strong>;
      case "italic":
        return <em key={key}>{token.value}</em>;
      case "citation":
        return (
          <span key={key} className="md-citation tabular-nums">
            {token.value}
          </span>
        );
      default:
        return <React.Fragment key={key}>{token.value}</React.Fragment>;
    }
  });
}

export const SafeMarkdown: React.FC<{ text: string; className?: string }> = ({
  text,
  className,
}) => {
  const blocks = parseMarkdownBlocks(text);
  if (blocks.length === 0) {
    return <div className={className}>{text}</div>;
  }

  return (
    <div className={className ? `${className} md-root` : "md-root"}>
      {blocks.map((block, idx) => {
        const key = `md-b-${idx}`;
        if (block.type === "heading") {
          return (
            <h4 key={key} className={`md-heading md-heading--h${block.level}`}>
              {renderInline(block.content, key)}
            </h4>
          );
        }
        if (block.type === "ul") {
          return (
            <ul key={key} className="md-list">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-li-${itemIdx}`}>
                  {renderInline(item, `${key}-li-${itemIdx}`)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol key={key} className="md-list md-list--ordered">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-li-${itemIdx}`}>
                  {renderInline(item, `${key}-li-${itemIdx}`)}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={key} className="md-paragraph">
            {block.lines.map((line, lineIdx) => (
              <React.Fragment key={`${key}-ln-${lineIdx}`}>
                {lineIdx > 0 && <br />}
                {renderInline(line, `${key}-ln-${lineIdx}`)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
};
