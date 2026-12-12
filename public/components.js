const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const paths = {
 home:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 new:'M12 5v14 M5 12h14',
 team:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
 policy:'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h7',
 lab:'M9 3h6 M10 3v6L4 19a1 1 0 0 0 1 2h14a1 1 0 0 0 1-2L14 9V3 M8 14h8',
 profile:'M20 21v-2a7 7 0 0 0-14 0v2 M13 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
 setup:'M9 3v4 M15 3v4 M7 7h10v4a5 5 0 0 1-10 0z M12 16v5',
 arrow:'M5 12h14 M13 6l6 6-6 6', back:'M19 12H5 M11 6l-6 6 6 6',
 refresh:'M20 7v5h-5 M4 17v-5h5 M6 6a8 8 0 0 1 13 2 M18 18a8 8 0 0 1-13-2',
 receipt:'M6 3l3 2 3-2 3 2 3-2v18l-3-2-3 2-3-2-3 2z M9 9h6 M9 13h6',
 check:'M5 12l4 4L19 6', clock:'M12 8v5l3 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
 shield:'M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6',
 logout:'M9 5H4v14h5 M9 12h12 M17 8l4 4-4 4',
 upload:'M12 16V3 M7 8l5-5 5 5 M4 15v6h16v-6',
 download:'M12 3v13 M7 11l5 5 5-5 M4 17v4h16v-4',
 search:'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
};
export const icon = name => `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.receipt}"/></svg>`;
export const brand = () => `<span class="brand-mark">${icon('receipt')}</span><span>Claim<span class="brand-tail">Pilot</span></span>`;
export function gauge(value) {
 const n = Math.max(0,Math.min(100,Number(value)||0));
 return `<div class="risk-gauge" role="img" aria-label="Risk review score ${n} out of 100"><svg viewBox="0 0 240 142" aria-hidden="true"><path class="gauge-track" d="M24 120 A96 96 0 0 1 216 120" pathLength="100"/><path class="gauge-fill" d="M24 120 A96 96 0 0 1 216 120" pathLength="100" stroke-dasharray="${n} 100"/><path class="gauge-ticks" d="M24 120h7 M52 52l5 5 M120 24v7 M188 52l-5 5 M216 120h-7"/><text class="gauge-value" x="120" y="100" text-anchor="middle">${n}<tspan class="gauge-denominator" dx="4">/100</tspan></text><text class="gauge-label" x="120" y="124" text-anchor="middle">REVIEW SCORE</text></svg><div class="gauge-range"><span>Lower priority</span><span>Higher priority</span></div></div>`;
}
export const employeeIdentity = (name, detail='Submitted by', large=false) => `<div class="employee-identity ${large?'large':''}"><span class="avatar">${esc((name||'').split(' ').slice(0,2).map(s=>s[0]).join(''))}</span><div>${detail?`<span class="identity-label">${esc(detail)}</span>`:''}<strong>${esc(name)}</strong></div></div>`;
