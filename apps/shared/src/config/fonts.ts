const LatoBlack = new URL('../assets/fonts/Lato/Lato-Black.woff2', import.meta.url).href;
const LatoBlackItalic = new URL('../assets/fonts/Lato/Lato-BlackItalic.woff2', import.meta.url).href;
const LatoBold = new URL('../assets/fonts/Lato/Lato-Bold.woff2', import.meta.url).href;
const LatoBoldItalic = new URL('../assets/fonts/Lato/Lato-BoldItalic.woff2', import.meta.url).href;
const LatoItalic = new URL('../assets/fonts/Lato/Lato-Italic.woff2', import.meta.url).href;
const LatoLight = new URL('../assets/fonts/Lato/Lato-Light.woff2', import.meta.url).href;
const LatoLightItalic = new URL('../assets/fonts/Lato/Lato-LightItalic.woff2', import.meta.url).href;
const LatoRegular = new URL('../assets/fonts/Lato/Lato-Regular.woff2', import.meta.url).href;
const LatoThin = new URL('../assets/fonts/Lato/Lato-Thin.woff2', import.meta.url).href;
const LatoThinItalic = new URL('../assets/fonts/Lato/Lato-ThinItalic.woff2', import.meta.url).href;
const LoraVariable = new URL('../assets/fonts/Lora/Lora-VariableFont_wght.woff2', import.meta.url).href;
const LoraVariableItalic = new URL('../assets/fonts/Lora/Lora-Italic-VariableFont_wght.woff2', import.meta.url).href;

const faces = [
  ['Lato', 100, LatoThin, LatoThinItalic],
  ['Lato', 300, LatoLight, LatoLightItalic],
  ['Lato', 400, LatoRegular, LatoItalic],
  ['Lato', 700, LatoBold, LatoBoldItalic],
  ['Lato', 900, LatoBlack, LatoBlackItalic],
  ['Lora', '400 700', LoraVariable, LoraVariableItalic],
] as const;

export const fonts = faces
  .flatMap(([family, weight, normal, italic]) =>
    [normal, italic].map(
      (src, index) => `
        @font-face {
          font-family: "${family}";
          src: url(${src}) format("woff2");
          font-weight: ${weight};
          font-style: ${index === 0 ? 'normal' : 'italic'};
          font-display: swap;
        }
      `
    )
  )
  .join('\n');
