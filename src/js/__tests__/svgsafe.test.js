// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { sanitizeSvg } from '../core/svgsafe.js';

const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const clean = (body, attrs = '') => sanitizeSvg(`<svg ${NS} ${attrs}>${body}</svg>`, document);

describe('sanitizeSvg', () => {
  it('ふつうの図はそのまま残す', () => {
    const svg = clean(
      '<defs><marker id="arrow"><path d="M0,0 L10,5"/></marker></defs><g class="node"><rect width="10" height="5" style="fill:#eee"/><text>開始</text></g><path marker-end="url(#arrow)" d="M0 0L5 5"/><use href="#arrow"/>',
      'viewBox="0 0 100 50"',
    );
    expect(svg.getAttribute('viewBox')).toBe('0 0 100 50');
    expect(svg.querySelector('text').textContent).toBe('開始');
    expect(svg.querySelector('path[marker-end]').getAttribute('marker-end')).toBe('url(#arrow)');
    expect(svg.querySelector('use').getAttribute('href')).toBe('#arrow');
    expect(svg.querySelector('rect').getAttribute('style')).toBe('fill:#eee');
  });

  it('スクリプト・foreignObject・アニメーションは中身ごと取り除く', () => {
    const svg = clean(
      '<script>alert(1)</script><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></div></foreignObject><set attributeName="href" to="javascript:alert(1)"/><g><script>x</script><text>ok</text></g>',
    );
    expect(svg.querySelector('script')).toBeNull();
    expect(svg.querySelector('foreignObject')).toBeNull();
    expect(svg.querySelector('set')).toBeNull();
    expect(svg.textContent).toBe('ok');
  });

  it('イベントの属性と、外やスクリプトへの参照を取り除く', () => {
    const svg = clean(
      '<a href="javascript:alert(1)"><text onclick="alert(1)">x</text></a><a xlink:href="https://evil.example/"><rect/></a><image href="https://evil.example/x.png"/><use href="data:image/svg+xml,..."/>',
      'onload="alert(1)"',
    );
    expect(svg.getAttribute('onload')).toBeNull();
    expect(svg.querySelector('text').getAttribute('onclick')).toBeNull();
    const as = svg.querySelectorAll('a');
    expect(as[0].getAttribute('href')).toBeNull();
    expect(as[1].getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBeNull();
    expect(svg.querySelector('image')).toBeNull();
    expect(svg.querySelector('use').getAttribute('href')).toBeNull();
  });

  it('style の外への url と @import を消す', () => {
    const svg = clean(
      '<style>@import url(https://evil.example/a.css); .n{fill:url(https://evil.example/p)} .m{fill:url(#grad)}</style><rect style="fill:url(https://x/y)"/>',
    );
    const css = svg.querySelector('style').textContent;
    expect(css).not.toContain('evil.example');
    expect(css).toContain('url(#grad)');
    expect(svg.querySelector('rect').getAttribute('style')).not.toContain('https');
  });

  it('SVG でない・壊れたものは null', () => {
    expect(sanitizeSvg('<div>x</div>', document)).toBeNull();
    expect(sanitizeSvg('<svg', document)).toBeNull();
    expect(sanitizeSvg(null, document)).toBeNull();
  });
});
