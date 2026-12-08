import { useEffect, useState } from 'react';

let engine: Promise<typeof import('mermaid').default> | undefined;

function loadMermaid() {
  return engine ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', htmlLabels: false, suppressErrorRendering: true,
      // Mermaid's translucent SVG label backgrounds let the arrow show through the text.
      themeCSS: '.edgeLabel rect.background { opacity: 1; }',
      maxTextSize: 50_000, maxEdges: 500,
      secure: ['secure', 'startOnLoad', 'securityLevel', 'htmlLabels', 'suppressErrorRendering', 'maxTextSize', 'maxEdges',
        'theme', 'themeCSS', 'themeVariables', 'dompurifyConfig'],
    });
    return mermaid;
  });
}

type Diagram = { source: string; url: string; width: number } | { source: string; error: true };

export function MermaidDiagram({ source }: { source: string }) {
  const [diagram, setDiagram] = useState<Diagram>();
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    void (async () => {
      const mermaid = await loadMermaid();
      if (!active) return;
      const { svg } = await mermaid.render(`diagram-${crypto.randomUUID()}`, source);
      if (!active) return;
      const { documentElement } = new DOMParser().parseFromString(svg, 'image/svg+xml');
      const width = Number(documentElement.getAttribute('viewBox')?.trim().split(/[\s,]+/)[2]);
      if (!Number.isFinite(width) || width <= 0) throw new Error('Invalid Mermaid diagram size.');
      // Display the result as an image; do not mount SVG markup or bind diagram interactions.
      url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      setDiagram({ source, url, width });
    })().catch(() => { if (active) setDiagram({ source, error: true }); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [source]);

  if (diagram?.source !== source) return <p role="status">Rendering Mermaid diagram…</p>;
  if ('error' in diagram) return <><p role="status">Could not render Mermaid diagram.</p><pre><code>{source}</code></pre></>;
  return <img className="markdown-diagram" src={diagram.url} width={diagram.width} alt="Mermaid diagram" />;
}
