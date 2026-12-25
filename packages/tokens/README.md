# `@maetek/kinetik-tokens`

Multi-platform **W3C Design Tokens**, brand SVG marks, ANSI CLI badges, and CSS / SwiftUI / Jetpack Compose emitters for **Kinetik** Web (`#00C6FF`), Desktop (`#0052FF`), Mobile (`#FF5500`), and Agent (`#7B2CBF`) surfaces.

- Zero runtime dependencies and zero `process.env` reads.
- Ships pre-compiled `tokens.css` (including `:root` and per-target `--kinetik-color-brand-foreground` with WCAG AA `>= 4.5:1` contrast) and `tokens.json` subpath exports alongside dual ESM/CJS TypeScript APIs (`computeContrastRatio`, `brandForegroundHex`).

## Usage

### CSS Custom Properties (Web & Tauri WebViews)

```ts
import '@maetek/kinetik-tokens/tokens.css';
```

Apply `data-kinetik-target="web" | "desktop" | "mobile"` and optional `data-kinetik-theme="dark"` on your root element. Emitted target rules are scoped with `:not([data-kinetik-component])` so child `Kinetik.*` primitives inherit brand CSS custom properties from `<KinetikTargetProvider>` instead of overriding them.

### TypeScript, Brand Marks & Native Emitters

```ts
import {
  BRAND_PALETTE,
  KINETIK_TOKENS,
  emitComposeTokens,
  emitSwiftUiTokens,
  renderAnsiBadge,
  renderBrandMarkSvg,
} from '@maetek/kinetik-tokens';

const webFavicon = renderBrandMarkSvg({ target: 'web', size: 16 });
const cliLabel = renderAnsiBadge('agent', 'Kinetik CLI');
const swift = emitSwiftUiTokens();
const compose = emitComposeTokens();
```
