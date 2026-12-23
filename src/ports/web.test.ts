import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Color from 'colorjs.io';

import { createWorkbenchColors } from '../theme';
import { flagship, themes } from '../registry';
import { opacity, parseHex, selectionAlpha, type Polarity } from '../tokens';
import { getAPCAContrast } from '../tools/readability-color';
import { APCA_NON_TEXT } from '../tools/readability-constants';
import { flattenEmbeddedAlpha } from './shared';
import { createWebPreview } from './web-preview';
import {
  createWebCss,
  createWebTokenDocument,
  webApcaThresholds,
  webSyntaxApcaFloor,
} from './web';

const tokensFor = (polarity: Polarity) => flagship(polarity).tokens;
const actionKinds = ['primary', 'secondary'] as const;
const enabledActionStates = ['default', 'hover', 'active'] as const;
const surfaces = ['page', 'content', 'chrome', 'overlay'] as const;

describe('web design token port', () => {
  it('exports DTCG 2025.10 sRGB tokens with semantic web paths', () => {
    const tokens = tokensFor('dark');
    const document = createWebTokenDocument(tokens, 'dark');

    assert.equal(document.color.$type, 'color');
    assert.equal(
      document.$schema,
      'https://www.designtokens.org/schemas/2025.10/format.json',
    );
    assert.deepEqual(document.color.surface.content.$value, {
      colorSpace: 'srgb',
      components: new Color(tokens.ui.background.hex).to('srgb').coords,
      hex: tokens.ui.background.hex,
    });
    assert.equal(
      document.color.text.primary.$value.hex,
      tokens.ui.foreground.hex,
    );
    assert.deepEqual(
      document.color.field.border.focus.$value,
      document.color.focus.ring.$value,
    );
    assert.equal(
      document.color.selection.background.$value.alpha,
      parseInt(selectionAlpha.active, 16) / 255,
    );
  });

  it('describes the source used by every resolved Web syntax color', () => {
    for (const theme of themes) {
      const tokens = theme.tokens;
      const syntax = createWebTokenDocument(tokens, theme.polarity).color.syntax;

      for (const name of Object.keys(tokens.syntax) as Array<keyof typeof tokens.syntax>) {
        const source = tokens.syntax[name];
        const resolved = syntax[name];
        if (resolved.$value.hex === source.hex) {
          assert.equal(resolved.$description, source.description);
        } else if (resolved.$value.hex === tokens.ui.foregroundMuted.hex) {
          assert.match(resolved.$description, /secondary text fallback/);
        } else {
          assert.equal(resolved.$value.hex, tokens.ui.foreground.hex);
          assert.match(resolved.$description, /primary text fallback/);
        }
      }
    }
  });

  it('preserves chromatic tonic hue for light comments and punctuation in Web CSS', () => {
    for (const slug of ['light', 'snow-2024'] as const) {
      const theme = themes.find(entry => entry.slug === slug);
      assert.ok(theme, `missing theme ${slug}`);
      const web = createWebTokenDocument(theme.tokens, theme.polarity).color;
      const thresholds = webApcaThresholds(theme.polarity);

      for (const name of ['comment', 'commentDoc', 'punctuation'] as const) {
        const token = web.syntax[name];
        assert.notEqual(
          token.$value.hex,
          web.text.secondary.$value.hex,
          `${slug} syntax.${name} collapsed to neutral text.secondary`,
        );
        const parsed = parseHex(token.$value.hex);
        assert.ok(
          parsed.Cz >= 0.02,
          `${slug} syntax.${name} lost chromatic saturation (Cz=${parsed.Cz.toFixed(4)})`,
        );
        assertContrast(
          `${slug} syntax.${name}`,
          token.$value,
          web.surface.content.$value,
          webSyntaxApcaFloor(name, thresholds),
        );
      }
    }
  });

  it('preserves dark translucent borders and light opaque borders', () => {
    const darkTokens = tokensFor('dark');
    const lightTokens = tokensFor('light');
    const dark = createWebTokenDocument(darkTokens, 'dark').color;
    const light = createWebTokenDocument(lightTokens, 'light').color;

    assert.equal(dark.border.default.$value.hex, darkTokens.ui.border.hex);
    assert.equal(
      dark.border.default.$value.alpha,
      parseInt(opacity.medium, 16) / 255,
    );
    assert.equal(
      dark.border.subtle.$value.alpha,
      parseInt(opacity.light, 16) / 255,
    );
    assert.equal(light.border.default.$value.hex, lightTokens.ui.border.hex);
    assert.equal(light.border.default.$value.alpha, undefined);
    assert.equal(light.border.subtle.$value.alpha, undefined);
  });

  it('uses the same link colors as VS Code', () => {
    for (const theme of themes) {
      const tokens = theme.tokens;
      const web = createWebTokenDocument(tokens, theme.polarity).color;
      const vscode = createWorkbenchColors(tokens, theme.polarity);

      assert.equal(web.link.default.$value.hex, vscode['textLink.foreground']);
      assert.equal(web.link.active.$value.hex, vscode['textLink.activeForeground']);
    }
  });

  it('exports surface-independent action backgrounds', () => {
    for (const theme of themes) {
      const tokens = theme.tokens;
      const web = createWebTokenDocument(tokens, theme.polarity).color;

      for (const kind of actionKinds) {
        const action = web.action[kind];
        const source = kind === 'primary'
          ? tokens.interactive.button
          : tokens.interactive.buttonSecondary;
        for (const state of ['default', 'hover', 'active', 'disabled'] as const) {
          assert.equal(
            action.background[state].$value.alpha,
            undefined,
            `${theme.slug} action.${kind}.${state} must not inherit its host surface`,
          );
          assert.equal(
            action.background[state].$value.hex,
            flattenEmbeddedAlpha(source.background[state], tokens.ui.background.hex),
            `${theme.slug} action.${kind}.${state} must preserve its VS Code content-surface appearance`,
          );
        }
      }
    }
  });

  it('generates framework-neutral CSS with system and explicit theme selection', () => {
    const dark = tokensFor('dark');
    const light = tokensFor('light');
    const css = createWebCss(themes);

    assert.match(css, /:root,\n\[data-hm-theme='light'\]/);
    assert.match(css, /@media \(prefers-color-scheme: dark\)/);
    assert.match(css, /:root:not\(\[data-hm-theme\]\)/);
    assert.match(css, /\[data-hm-theme='dark'\]/);
    assert.match(
      css,
      new RegExp(`--hm-color-surface-content: ${light.ui.background.hex}`),
    );
    assert.match(
      css,
      new RegExp(`--hm-color-surface-content: ${dark.ui.background.hex}`),
    );
    assert.match(css, /--hm-color-selection-background: #[0-9A-F]{8}/);
  });

  it('exports an explicit CSS selector for every registered theme', () => {
    const css = createWebCss(themes);

    for (const theme of themes) {
      assert.match(css, new RegExp(`\\[data-hm-theme='${theme.slug}'\\]`));
      assert.match(
        css,
        new RegExp(
          `\\[data-hm-theme='${theme.slug}'\\] \\{[\\s\\S]*?color-scheme: ${theme.polarity};[\\s\\S]*?--hm-color-surface-content: ${theme.tokens.ui.background.hex}`,
        ),
      );
    }
  });

  it('generates an accessible, self-contained preview with valid public links', () => {
    const css = createWebCss(themes);
    const preview = createWebPreview(themes);

    assert.match(preview, /<html lang="en">/);
    assert.match(
      preview,
      /<link rel="stylesheet" href="\.\/hatsune-miku-theme\.css">/,
    );
    assert.match(preview, /<a[^>]+href="#main"[^>]*>Skip to content<\/a>/);
    assert.match(preview, /<fieldset[^>]*>/);
    assert.match(preview, /<legend>Theme<\/legend>/);
    for (const theme of ['system', 'light', 'dark']) {
      assert.match(
        preview,
        new RegExp(`type="radio" name="theme" value="${theme}"`),
      );
    }
    assert.match(preview, /<pre[^>]*aria-label="Syntax color sample"/);
    assert.match(preview, /<label for="preview-email">Email address<\/label>/);
    assert.doesNotMatch(preview, /<(?:script|link)[^>]+https?:\/\//i);
    assert.doesNotMatch(preview, /#[0-9a-f]{3,8}\b/i);

    const displayedTokens = [...preview.matchAll(/data-token="(--hm-[a-z0-9-]+)"/g)]
      .map(match => match[1]);
    assert.equal(new Set(displayedTokens).size, displayedTokens.length);
    for (const token of displayedTokens) {
      assert.match(css, new RegExp(`${token}:`), `missing ${token}`);
    }
    const referencedTokens = new Set(
      [...preview.matchAll(/var\((--hm-[a-z0-9-]+)\)/g)].map(match => match[1]),
    );
    for (const token of referencedTokens) {
      assert.match(css, new RegExp(`${token}:`), `missing ${token}`);
    }

    for (const artifact of [
      'hatsune-miku-theme.css',
      'hatsune-miku-theme-light.tokens.json',
      'hatsune-miku-theme-dark.tokens.json',
    ]) {
      const escapedArtifact = artifact.replace(/\./g, '\\.');
      assert.match(preview, new RegExp(`<a href="\\./${escapedArtifact}">`));
    }
    assert.doesNotMatch(
      preview,
      /hatsune-miku(?:\.css|-(?:light|dark)\.tokens\.json)/,
    );
  });

  it('offers every registered theme in the preview and token downloads', () => {
    const preview = createWebPreview(themes);

    for (const theme of themes) {
      assert.match(
        preview,
        new RegExp(`type="radio" name="theme" value="${theme.slug}"`),
      );
      assert.match(
        preview,
        new RegExp(`href="\\./hatsune-miku-theme-${theme.slug}\\.tokens\\.json"`),
      );
      assert.ok(
        preview.includes(
          `<input type="radio" name="theme" value="${theme.slug}" data-theme-label="${theme.shortName}">\n              <span>${theme.shortName}</span>`,
        ),
        `missing preview radio label for ${theme.slug} (${theme.shortName})`,
      );
      assert.ok(
        preview.includes(
          `<a href="./hatsune-miku-theme-${theme.slug}.tokens.json">${theme.shortName} DTCG tokens</a>`,
        ),
        `missing DTCG token link label for ${theme.slug} (${theme.shortName})`,
      );
    }

    const expectedLabels = [
      ['light', 'Snow Miku 2026'],
      ['dark', 'Original Dark'],
      ['snow-2024', 'Snow Miku 2024'],
      ['mm-2025', 'Magical Mirai 2025'],
    ] as const;
    for (const [slug, label] of expectedLabels) {
      assert.ok(
        preview.includes(
          `<input type="radio" name="theme" value="${slug}" data-theme-label="${label}">\n              <span>${label}</span>`,
        ),
        `expected preview radio label "${label}" for ${slug}`,
      );
      assert.ok(
        preview.includes(
          `<a href="./hatsune-miku-theme-${slug}.tokens.json">${label} DTCG tokens</a>`,
        ),
        `expected DTCG token link label "${label} DTCG tokens" for ${slug}`,
      );
    }
  });

  it('keeps Web text, syntax, action, boundary, and focus pairs on the VS Code APCA thresholds', () => {
    for (const theme of themes) {
      const variant = theme.slug;
      const tokens = theme.tokens;
      const thresholds = webApcaThresholds(theme.polarity);
      const web = createWebTokenDocument(tokens, theme.polarity).color;

      assertContrastPairs(variant, [
        ['text.secondary on content', web.text.secondary.$value, web.surface.content.$value, thresholds.secondary],
        ['text.subtle on content', web.text.subtle.$value, web.surface.content.$value, thresholds.tertiary],
        ['text.secondary on page', web.text.secondary.$value, web.surface.page.$value, thresholds.secondary],
        ['text.onChrome.secondary', web.text.onChrome.secondary.$value, web.surface.chrome.$value, thresholds.secondary],
        ['text.onOverlay.secondary', web.text.onOverlay.secondary.$value, web.surface.overlay.$value, thresholds.secondary],
        ['text.placeholder in field', web.text.placeholder.$value, web.field.background.$value, thresholds.tertiary],
        ['accent.secondary on page', web.accent.secondary.$value, web.surface.page.$value, thresholds.secondary],
        ['accent.secondary on chrome', web.accent.secondary.$value, web.surface.chrome.$value, thresholds.secondary],
        ['link.default on overlay', web.link.default.$value, web.surface.overlay.$value, thresholds.secondary],
      ]);

      for (const surface of surfaces) {
        assertContrast(
          `${variant} text.primary on ${surface}`,
          web.text.primary.$value,
          web.surface[surface].$value,
          thresholds.primary,
        );
      }

      for (const name of ['default', 'active'] as const) {
        assertContrast(
          `${variant} link.${name}`,
          web.link[name].$value,
          web.surface.content.$value,
          thresholds.secondary,
        );
      }

      for (const name of ['success', 'warning', 'error', 'info'] as const) {
        assertContrast(
          `${variant} status.${name}`,
          web.status[name].$value,
          web.surface.content.$value,
          thresholds.secondary,
        );
      }

      for (const [name, syntax] of Object.entries(web.syntax) as Array<[keyof typeof tokens.syntax, { $value: ColorValue }]>) {
        assertContrast(
          `${variant} syntax.${String(name)}`,
          syntax.$value,
          web.surface.content.$value,
          webSyntaxApcaFloor(name, thresholds),
        );
      }

      for (const kind of actionKinds) {
        const action = web.action[kind];
        for (const state of enabledActionStates) {
          assertContrast(
            `${variant} action.${kind}.${state}`,
            action.foreground[state].$value,
            action.background[state].$value,
            thresholds.tertiary,
          );
        }
        assertContrast(
          `${variant} action.${kind}.boundary`,
          action.border.default.$value,
          web.surface.content.$value,
          APCA_NON_TEXT,
        );
      }

      assert.notEqual(
        web.field.border.hover.$value.hex,
        web.field.border.default.$value.hex,
        `${variant} field.border.hover must differ from field.border.default`,
      );

      for (const state of ['default', 'hover', 'focus'] as const) {
        assertContrast(
          `${variant} field.border.${state}`,
          web.field.border[state].$value,
          web.field.background.$value,
          APCA_NON_TEXT,
        );
      }

      for (const surface of surfaces) {
        assertContrast(
          `${variant} focus.ring on ${surface}`,
          web.focus.ring.$value,
          web.surface[surface].$value,
          APCA_NON_TEXT,
        );
      }
    }
  });
});

interface ColorValue {
  hex: string;
}

type ContrastPair = readonly [string, ColorValue, ColorValue, number];

function assertContrastPairs(prefix: string, pairs: readonly ContrastPair[]): void {
  for (const [name, foreground, background, minimum] of pairs) {
    assertContrast(`${prefix} ${name}`, foreground, background, minimum);
  }
}

function assertContrast(
  name: string,
  foreground: ColorValue,
  background: ColorValue,
  minimum: number,
): void {
  const lc = Math.abs(getAPCAContrast(foreground.hex, background.hex).lc);
  assert.ok(lc >= minimum, `${name}: Lc ${lc.toFixed(1)} < ${minimum}`);
}
