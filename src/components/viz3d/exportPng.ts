/** The chart on screen (3D canvas or SVG) as a PNG with its title and legend. */
import { downloadText } from '../../lib/holdings';

const PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-family', 'font-weight', 'text-anchor'];

/** An SVG as an image: CSS variables and inherited styles are written onto each element first. */
function svgImage(svg: SVGSVGElement): Promise<HTMLImageElement> {
  const copy = svg.cloneNode(true) as SVGSVGElement, from = svg.querySelectorAll('*'), to = copy.querySelectorAll('*');
  from.forEach((el, i) => { const css = getComputedStyle(el); for (const p of PROPS) to[i].setAttribute(p, css.getPropertyValue(p)); (to[i] as SVGElement).removeAttribute('style'); });
  const w = svg.width.baseVal.value, h = svg.height.baseVal.value;
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); copy.setAttribute('width', String(w)); copy.setAttribute('height', String(h));
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img); img.onerror = () => fail(new Error('The chart could not be drawn'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  });
}

export async function exportPng(host: HTMLElement, title: string, legend: { name: string; color: string }[], name: string) {
  const gl = host.querySelector<HTMLCanvasElement>('.viz-3d canvas');
  const svg = host.querySelector<SVGSVGElement>('svg.recharts-surface, svg[role=img]');
  if (!gl && !svg) throw new Error('No chart to export');
  const src = gl || (await svgImage(svg!));
  const w = gl ? gl.clientWidth : svg!.width.baseVal.value, h = gl ? gl.clientHeight : svg!.height.baseVal.value;
  const css = getComputedStyle(host), v = (n: string) => css.getPropertyValue(n).trim();
  const c = document.createElement('canvas'), k = 2, pad = 16, W = Math.max(w, 480) + pad * 2, H = h + 48 + Math.ceil(legend.length / 2) * 18 + pad;
  c.width = W * k; c.height = H * k;
  const g = c.getContext('2d')!;
  g.scale(k, k); g.fillStyle = v('--card'); g.fillRect(0, 0, W, H);
  g.fillStyle = v('--ink'); g.font = '700 16px system-ui, sans-serif'; g.fillText(title, pad, 28);
  g.drawImage(src, pad, 44, w, h);
  g.font = '12px system-ui, sans-serif';
  legend.forEach((l, i) => {
    const x = pad + (i % 2) * ((W - pad * 2) / 2), y = h + 56 + Math.floor(i / 2) * 18;
    g.fillStyle = l.color; g.fillRect(x, y - 9, 10, 10); g.fillStyle = v('--ink'); g.fillText(l.name, x + 16, y);
  });
  const bytes = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), (x) => x.charCodeAt(0));
  await downloadText(name, bytes, 'image/png');
}
