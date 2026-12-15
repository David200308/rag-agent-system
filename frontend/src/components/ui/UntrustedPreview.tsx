"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Renderers for documents whose content we don't trust (uploaded files, files written in a sandbox).
 *
 * HTML goes in an iframe with an empty `sandbox` (opaque origin, no scripts, forms, popups or
 * top navigation), and a CSP <meta> is injected first so the document can't load remote
 * resources either (no tracking pixels / IP leaks). Extra CSP policies in the file itself can
 * only tighten this, never loosen it.
 */
const HTML_PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

function htmlSrcDoc(html: string) {
  return `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">` +
         `<meta name="referrer" content="no-referrer">` + html;
}

export function UntrustedHtml({ html, title }: { html: string; title: string }) {
  return (
    <iframe
      sandbox=""
      srcDoc={htmlSrcDoc(html)}
      referrerPolicy="no-referrer"
      title={title}
      className="h-full w-full border-0 bg-white"
    />
  );
}

export function UntrustedMarkdown({ text }: { text: string }) {
  return (
    // No rehype-raw: raw HTML inside the markdown is shown as text, never rendered.
    <div className="prose prose-sm dark:prose-invert max-w-none p-6">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
          ),
          // Don't fetch remote images from an untrusted doc; show the alt text instead.
          img: ({ alt }) => <span className="text-[--color-muted]">[image{alt ? `: ${alt}` : ""}]</span>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
