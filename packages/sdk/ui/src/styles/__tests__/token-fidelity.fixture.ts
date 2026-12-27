/**
 * Pack 17 Samsung-light token fixture.
 * Source of truth: docs/design-prototype/styles.css lines 1-200.
 * Hex = verbatim from prototype (for docs/fixture comparison).
 * Rgb = decimal triple, space-separated (R G B) — runtime tokens.css format.
 * Raw = verbatim non-color value from prototype.
 * ADR-0021: two-format split is explicit — hex for docs/fixtures, R G B for runtime tokens.
 *
 * #525 (2026-09-27): this fixture is no longer a byte-for-byte mirror of the
 * frozen prototype. The prototype's own status/severity badges use the raw
 * status hue as label-text foreground, which measures below WCAG AA 4.5:1
 * for 6 of 8 reporter statuses and all 4 severity levels — the prototype is
 * not silent here, it is wrong, so runtime intentionally deviates.
 * `--color-storm-cloud` was nudged darker (104 115 134 -> 102 112 131,
 * hue/saturation unchanged) and each `--status-reporter-*`/`--severity-*`
 * entry below gained a paired `-label` token: same hue, darkened only,
 * until it clears 4.5:1 against its own tint background. The base token is
 * unchanged and still used for the dot/tint.
 * #750 (2026-10-04): semantic text gained parallel `-label` tokens using the
 * same hue/saturation and the lightest HLS value that clears 4.5:1 on the
 * supported light surfaces, its 14% tint, and actual tinted badge row states.
 * The semantic base tokens remain.
 * #799 (2026-10-06): internal Task status labels gained matching `-label`
 * tokens measured on each status tint over every Task badge surface.
 * #1945: caption is 12px, matching the current DESIGN typography contract.
 * #2456: white card palette; canvas and muted text have independent semantic values.
 * #4639: `--shadow-focus` reads roles as valid colours; label, info fill, fallback, scrim and effect roles were added.
 * #2722: the owner's v3 look (white chrome, #eceff3 canvas, neutral two-layer shadows, card frame tokens);
 * labels that fell below 4.5:1 on their tint over the new canvas were darkened again (HLS lightness only).
 */

export interface TokenEntry {
  tokenName: string;
  hex?: string;
  rgb?: string;
  raw?: string;
}

export const PACK_17_TOKENS: TokenEntry[] = [
  // --- Raw color tokens ---
  { tokenName: '--color-pitch-black', hex: '#eceff3', rgb: '236 239 243' },
  { tokenName: '--color-graphite', hex: '#ffffff', rgb: '255 255 255' },
  { tokenName: '--color-deep-slate', hex: '#f8fafc', rgb: '248 250 252' },
  { tokenName: '--color-charcoal-grey', hex: '#e5eaf0', rgb: '229 234 240' },
  { tokenName: '--color-muted-ash', hex: '#dce1e7', rgb: '220 225 231' },
  { tokenName: '--color-gunmetal', hex: '#94a3b8', rgb: '148 163 184' },
  { tokenName: '--color-porcelain', hex: '#101828', rgb: '16 24 40' },
  { tokenName: '--color-light-steel', hex: '#374151', rgb: '55 65 81' },
  { tokenName: '--color-storm-cloud', hex: '#667083', rgb: '102 112 131' },
  { tokenName: '--color-fog-grey', hex: '#98a2b3', rgb: '152 162 179' },
  { tokenName: '--color-alabaster', hex: '#e5e5e6', rgb: '229 229 230' },
  { tokenName: '--color-neon-lime', hex: '#1428a0', rgb: '20 40 160' },
  { tokenName: '--color-aether-blue', hex: '#1428a0', rgb: '20 40 160' },
  { tokenName: '--color-forest-green', hex: '#008d4c', rgb: '0 141 76' },
  { tokenName: '--color-cyan-spark', hex: '#00a9e0', rgb: '0 169 224' },
  { tokenName: '--color-emerald', hex: '#18a86b', rgb: '24 168 107' },
  { tokenName: '--color-warning-red', hex: '#d92d3a', rgb: '217 45 58' },
  { tokenName: '--color-deep-violet', hex: '#3157d5', rgb: '49 87 213' },
  { tokenName: '--color-amethyst', hex: '#6a8dff', rgb: '106 141 255' },
  { tokenName: '--color-amber', hex: '#a56300', rgb: '165 99 0' },

  // --- Entity icon tokens (#801) ---
  { tokenName: '--entity-icon-voc', hex: '#5e6ad2', rgb: '94 106 210' },
  { tokenName: '--entity-icon-evidence', hex: '#02b8cc', rgb: '2 184 204' },
  { tokenName: '--entity-icon-finding', hex: '#e4f222', rgb: '228 242 34' },
  { tokenName: '--entity-icon-request', hex: '#f2c46d', rgb: '242 196 109' },
  { tokenName: '--entity-icon-task', hex: '#27a644', rgb: '39 166 68' },
  { tokenName: '--entity-icon-survey', hex: '#8b5cf6', rgb: '139 92 246' },
  { tokenName: '--entity-icon-foreground-light', hex: '#ffffff', rgb: '255 255 255' },
  { tokenName: '--entity-icon-foreground-dark', hex: '#08090a', rgb: '8 9 10' },
  { tokenName: '--accent-voc', raw: 'var(--color-aether-blue)' },
  { tokenName: '--accent-task', raw: 'var(--color-amethyst)' },

  // --- Semantic text tokens ---
  { tokenName: '--text-primary', raw: 'var(--color-porcelain)' },
  { tokenName: '--text-placeholder', hex: '#9ca3af', rgb: '156 163 175' },
  { tokenName: '--text-secondary', raw: 'var(--color-light-steel)' },
  { tokenName: '--text-muted', raw: '91 102 120' },
  { tokenName: '--text-disabled', raw: 'var(--color-fog-grey)' },
  { tokenName: '--text-danger', raw: 'var(--color-warning-red)' },
  { tokenName: '--text-warning', raw: 'var(--color-amber)' },
  { tokenName: '--text-success', raw: 'var(--color-emerald)' },
  { tokenName: '--text-info', raw: 'var(--color-cyan-spark)' },
  { tokenName: '--text-success-label', hex: '#10734a', rgb: '16 115 74' },
  { tokenName: '--text-info-label', hex: '#006f94', rgb: '0 111 148' },
  // #2950 13 A: shared link text alias, same value as the accent it replaces.
  { tokenName: '--text-link', raw: 'var(--accent-primary)' },
  { tokenName: '--text-warning-label', hex: '#8e5500', rgb: '142 85 0' },
  { tokenName: '--text-danger-label', hex: '#b2202b', rgb: '178 32 43' },
  { tokenName: '--text-on-accent', hex: '#ffffff', rgb: '255 255 255' },

  // --- Surface tokens ---
  { tokenName: '--surface-canvas', raw: '236 239 243' },
  { tokenName: '--surface-sidebar', hex: '#ffffff', rgb: '255 255 255' },
  { tokenName: '--surface-list', raw: 'var(--color-pitch-black)' },
  { tokenName: '--surface-row-hover', hex: '#f6f8fa', rgb: '246 248 250' },
  { tokenName: '--surface-sunken-in-card', hex: '#f6f8fa', rgb: '246 248 250' },
  { tokenName: '--surface-row-selected', hex: '#d8e7fb', rgb: '216 231 251' },
  { tokenName: '--surface-detail', raw: 'var(--color-graphite)' },
  { tokenName: '--surface-popover', raw: 'var(--color-graphite)' },
  { tokenName: '--surface-field', raw: 'transparent' },
  { tokenName: '--surface-field-filled', hex: '#ffffff', rgb: '255 255 255' },
  { tokenName: '--surface-blocked', hex: '#eceff3', rgb: '236 239 243' },
  { tokenName: '--surface-card', raw: 'var(--color-graphite)' },
  { tokenName: '--surface-card-elevated', raw: 'var(--color-graphite)' },
  { tokenName: '--surface-band', raw: 'var(--color-graphite)' },
  { tokenName: '--surface-pane-floor', hex: '#dce1e7', rgb: '220 225 231' },

  // --- Border tokens ---
  { tokenName: '--border-subtle', raw: 'var(--color-charcoal-grey)' },
  { tokenName: '--border-strong', raw: 'var(--color-muted-ash)' },
  { tokenName: '--border-card', raw: 'var(--color-muted-ash)' },
  { tokenName: '--border-chrome', hex: '#e3e7ec', rgb: '227 231 236' },
  { tokenName: '--border-row', hex: '#eef1f5', rgb: '238 241 245' },
  { tokenName: '--border-pane', hex: '#8b96a7', rgb: '139 150 167' },
  { tokenName: '--border-selected', raw: 'var(--color-aether-blue)' },
  { tokenName: '--border-default-fallback', hex: '#e5e7eb', rgb: '229 231 235' },
  // #2028: shared accent definitions moved from platform-tokens.css; values unchanged.
  { tokenName: '--accent-primary', raw: 'var(--color-neon-lime)' },
  { tokenName: '--accent-primary-hover', raw: '16 32 128' },
  { tokenName: '--accent-primary-soft', raw: '228 232 246' },
  { tokenName: '--accent-primary-label', raw: 'var(--accent-primary)' },
  { tokenName: '--accent-info', raw: 'var(--color-cyan-spark)' },
  { tokenName: '--accent-info-soft', raw: '228 232 246' },
  { tokenName: '--accent-success', raw: 'var(--color-emerald)' },
  { tokenName: '--accent-success-soft', raw: '227 245 237' },
  { tokenName: '--accent-warn', raw: 'var(--color-amber)' },
  { tokenName: '--accent-warn-soft', raw: '244 236 224' },
  { tokenName: '--accent-danger', raw: 'var(--color-warning-red)' },
  { tokenName: '--accent-danger-soft', raw: '250 229 231' },
  { tokenName: '--accent-neutral', raw: 'var(--color-storm-cloud)' },
  { tokenName: '--accent-neutral-soft', raw: 'var(--color-deep-slate)' },
  { tokenName: '--focus-ring', raw: 'var(--color-neon-lime)' },
  { tokenName: '--focus-ring-danger', raw: 'var(--color-warning-red)' },

  // --- Status tokens (Reporter-facing) ---
  { tokenName: '--status-reporter-received', raw: 'var(--color-cyan-spark)' },
  { tokenName: '--status-reporter-received-label', hex: '#006a8d', rgb: '0 106 141' },
  { tokenName: '--status-reporter-reviewing', raw: 'var(--color-aether-blue)' },
  { tokenName: '--status-reporter-reviewing-label', raw: 'var(--color-aether-blue)' },
  { tokenName: '--status-reporter-assigned', raw: 'var(--color-deep-violet)' },
  { tokenName: '--status-reporter-assigned-label', hex: '#2c53d4', rgb: '44 83 212' },
  { tokenName: '--status-reporter-progress', raw: 'var(--color-amethyst)' },
  { tokenName: '--status-reporter-progress-label', hex: '#1048ff', rgb: '16 72 255' },
  { tokenName: '--status-reporter-prep', raw: 'var(--color-amber)' },
  { tokenName: '--status-reporter-prep-label', hex: '#8d5400', rgb: '141 84 0' },
  { tokenName: '--status-reporter-resolved', raw: 'var(--color-emerald)' },
  { tokenName: '--status-reporter-resolved-label', hex: '#107148', rgb: '16 113 72' },
  { tokenName: '--status-reporter-reopened', raw: 'var(--color-warning-red)' },
  { tokenName: '--status-reporter-reopened-label', hex: '#b8222c', rgb: '184 34 44' },
  { tokenName: '--status-reporter-closed', raw: 'var(--color-fog-grey)' },
  { tokenName: '--status-reporter-closed-label', hex: '#596478', rgb: '89 100 120' },

  // --- Status tokens (Internal Task) ---
  { tokenName: '--status-internal-backlog', raw: 'var(--color-fog-grey)' },
  { tokenName: '--status-internal-todo', raw: 'var(--color-storm-cloud)' },
  { tokenName: '--status-internal-doing', raw: 'var(--color-aether-blue)' },
  { tokenName: '--status-internal-review', raw: 'var(--color-amethyst)' },
  { tokenName: '--status-internal-done', raw: 'var(--color-emerald)' },
  { tokenName: '--status-internal-released', raw: 'var(--color-cyan-spark)' },
  { tokenName: '--status-internal-reopened', raw: 'var(--color-warning-red)' },
  { tokenName: '--status-internal-backlog-label', hex: '#576276', rgb: '87 98 118' },
  { tokenName: '--status-internal-todo-label', hex: '#565e6f', rgb: '86 94 111' },
  { tokenName: '--status-internal-doing-label', raw: 'var(--color-aether-blue)' },
  { tokenName: '--status-internal-review-label', hex: '#0f47ff', rgb: '15 71 255' },
  { tokenName: '--status-internal-done-label', hex: '#106c45', rgb: '16 108 69' },
  { tokenName: '--status-internal-released-label', hex: '#00688b', rgb: '0 104 139' },
  { tokenName: '--status-internal-reopened-label', hex: '#b2202b', rgb: '178 32 43' },

  // --- Severity / signal tokens ---
  { tokenName: '--severity-low', raw: 'var(--color-storm-cloud)' },
  { tokenName: '--severity-low-label', hex: '#5a6474', rgb: '90 100 116' },
  { tokenName: '--severity-medium', raw: 'var(--color-amber)' },
  { tokenName: '--severity-medium-label', hex: '#8f5500', rgb: '143 85 0' },
  { tokenName: '--severity-high', hex: '#f08a4a', rgb: '240 138 74' },
  { tokenName: '--severity-high-label', hex: '#a6480e', rgb: '166 72 14' },
  { tokenName: '--severity-critical', raw: 'var(--color-warning-red)' },
  { tokenName: '--severity-critical-label', hex: '#bc222d', rgb: '188 34 45' },
  { tokenName: '--confidence-low', raw: 'var(--color-storm-cloud)' },
  { tokenName: '--confidence-medium', raw: 'var(--color-cyan-spark)' },
  { tokenName: '--confidence-high', raw: 'var(--color-emerald)' },

  // --- Managed System identity tokens ---
  { tokenName: '--managed-system-tableau', hex: '#5e6ad2', rgb: '94 106 210' },
  { tokenName: '--managed-system-power-bi', hex: '#f2c46d', rgb: '242 196 109' },
  { tokenName: '--managed-system-looker', hex: '#02b8cc', rgb: '2 184 204' },
  { tokenName: '--managed-system-metabase', hex: '#27a644', rgb: '39 166 68' },
  { tokenName: '--managed-system-default', raw: 'var(--color-storm-cloud)' },

  // --- Layout tokens ---
  { tokenName: '--sidebar-width', raw: '240px' },
  { tokenName: '--rail-width', raw: '52px' },
  { tokenName: '--detail-panel-width', raw: '440px' },
  // #2339: declared page-condition overlay, separate from the detail aside.
  { tokenName: '--page-condition-layer-width', raw: '360px' },
  { tokenName: '--toolbar-height', raw: '50px' },
  { tokenName: '--topbar-height', raw: '50px' },
  // #867: the fixed TriageActions footer height; the toast offset sits above
  // it. Not in the frozen prototype.
  { tokenName: '--panel-footer-max', raw: '101px' },
  // #993: motion tokens (ADR-0063). Not in the frozen prototype.
  { tokenName: '--motion-duration-fast', raw: '110ms' },
  { tokenName: '--motion-duration-base', raw: '150ms' },
  { tokenName: '--motion-duration-slow', raw: '200ms' },
  { tokenName: '--motion-ease-standard', raw: 'cubic-bezier(0.2, 0.7, 0.25, 1)' },
  { tokenName: '--motion-ease-enter', raw: 'cubic-bezier(0.15, 0.65, 0.25, 1)' },
  { tokenName: '--motion-ease-exit', raw: 'cubic-bezier(0.35, 0, 0.65, 1)' },
  { tokenName: '--entity-link-inventory-min-width', raw: '1040px' },
  { tokenName: '--entity-link-inventory-narrow-col-width', raw: '104px' },
  { tokenName: '--entity-link-inventory-row-height', raw: '52px' },
  { tokenName: '--entity-link-object-row-grid', raw: '24px auto 1fr auto' },
  { tokenName: '--entity-link-object-id-min-width', raw: '64px' },
  { tokenName: '--row-height-compact', raw: '44px' },
  { tokenName: '--row-height-default', raw: '60px' },
  { tokenName: '--row-height-expanded', raw: '96px' },
  // #782 (2026-10-06): shared token for values repeated as arbitrary classes (owner
  // directive); not in the frozen prototype.
  { tokenName: '--row-accent-width', raw: '3px' },
  { tokenName: '--badge-height', raw: '20px' },
  { tokenName: '--icon-size-sm', raw: '12px' },
  { tokenName: '--icon-size-md', raw: '16px' },
  { tokenName: '--icon-size-lg', raw: '20px' },

  // --- Spacing scale ---
  { tokenName: '--spacing-4', raw: '4px' },
  { tokenName: '--spacing-8', raw: '8px' },
  { tokenName: '--spacing-12', raw: '12px' },
  { tokenName: '--spacing-16', raw: '16px' },
  { tokenName: '--spacing-20', raw: '20px' },
  { tokenName: '--spacing-24', raw: '24px' },
  { tokenName: '--spacing-28', raw: '28px' },
  { tokenName: '--spacing-32', raw: '32px' },
  { tokenName: '--spacing-36', raw: '36px' },
  { tokenName: '--spacing-40', raw: '40px' },
  { tokenName: '--spacing-48', raw: '48px' },
  { tokenName: '--spacing-64', raw: '64px' },

  // --- Radius ---
  { tokenName: '--radius-sm', raw: '2px' },
  { tokenName: '--radius-md', raw: '6px' },
  { tokenName: '--radius-lg', raw: '8px' },
  { tokenName: '--radius-xl', raw: '12px' },
  { tokenName: '--radius-card', raw: '10px' },
  // #782 (2026-10-06): shared token for values repeated as arbitrary classes (owner
  // directive); not in the frozen prototype.
  { tokenName: '--radius-icon-chip', raw: '5px' },
  { tokenName: '--radius-pill', raw: '9999px' },

  // --- Shadows ---
  { tokenName: '--shadow-sm', raw: '0 1px 3px rgba(16, 24, 40, 0.07), 0 1px 2px rgba(16, 24, 40, 0.04)' },
  { tokenName: '--shadow-md', raw: '0 12px 32px rgba(17, 24, 39, 0.14), 0 2px 6px rgba(17, 24, 39, 0.08)' },
  { tokenName: '--shadow-subtle', raw: 'rgb(229, 234, 240) 0px 0px 0px 1px inset' },
  { tokenName: '--shadow-subtle-2', raw: 'rgba(17, 24, 39, 0.08) 0px 0px 0px 1px' },
  { tokenName: '--shadow-xl', raw: '0 12px 32px rgba(17, 24, 39, 0.14), 0 2px 6px rgba(17, 24, 39, 0.08)' },
  { tokenName: '--shadow-focus', raw: '0 0 0 2px rgb(var(--surface-card)), 0 0 0 4px rgb(var(--focus-ring))' },
  { tokenName: '--scrim-modal', raw: 'rgb(0 0 0 / 0.8)' },
  { tokenName: '--scrim-palette', raw: 'rgb(var(--accent-primary) / 0.16)' },
  { tokenName: '--stale-tint-blend', raw: 'multiply' },
  { tokenName: '--skeleton-pulse-brightness', raw: '0.94' },
  { tokenName: '--stand-in-brightness', raw: '0.95' },

  // --- Typography: font families ---
  {
    tokenName: '--font-sans',
    raw: "'Inter Variable', 'Inter', 'Pretendard Variable', 'Pretendard', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif",
  },
  {
    tokenName: '--font-mono',
    raw: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  },

  // --- Typography: sizes ---
  { tokenName: '--text-caption', raw: '12px' },
  { tokenName: '--text-tiny', raw: '11px' },
  { tokenName: '--text-xs', raw: '12px' },
  { tokenName: '--text-sm', raw: '13px' },
  { tokenName: '--text-body', raw: '13px' },
  { tokenName: '--text-page-title', raw: '18px' },
  { tokenName: '--text-section-title', raw: '15px' },
  { tokenName: '--text-stat', raw: '28px' },
  { tokenName: '--text-mono', raw: '12.5px' },
  { tokenName: '--text-chart-mark', raw: '12px' },
  { tokenName: '--text-md', raw: '15px' },
  { tokenName: '--text-lg', raw: '17px' },
  { tokenName: '--text-xl', raw: '20px' },
  { tokenName: '--text-heading', raw: '24px' },
  { tokenName: '--text-heading-lg', raw: '32px' },
  { tokenName: '--text-display', raw: '48px' },
  { tokenName: '--text-system-mark', raw: '8px' },
  // #782 (2026-10-06): shared token for values repeated as arbitrary classes (owner
  // directive); not in the frozen prototype.
  { tokenName: '--text-micro', raw: '9px' },

  // --- Typography: leading ---
  { tokenName: '--leading-tight', raw: '1.2' },
  { tokenName: '--leading-normal', raw: '1.4' },
  { tokenName: '--leading-relaxed', raw: '1.6' },
  // #797 (2026-10-06): compact note leading shared by Callout and the milestone source summary; not in the
  // frozen prototype token block (the prototype Callout used it inline).
  { tokenName: '--leading-note', raw: '1.55' },

  // --- Typography: tracking ---
  { tokenName: '--tracking-tight', raw: '-0.22px' },
  { tokenName: '--tracking-normal', raw: '-0.13px' },
  { tokenName: '--tracking-wide', raw: '0.04em' },
  // #782 (2026-10-06): shared token for values repeated as arbitrary classes (owner
  // directive); not in the frozen prototype.
  { tokenName: '--tracking-kind-label', raw: '0.01em' },
];

/** Map from tokenName → TokenEntry for O(1) lookup in tests. */
export const PACK_17_TOKEN_MAP = new Map(PACK_17_TOKENS.map((t) => [t.tokenName, t]));
