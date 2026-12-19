// base64 keeps them valid inside unquoted CSS url()
const svg = (markup: string) => `data:image/svg+xml;base64,${btoa(markup)}`;

export const NoiseImage = svg(
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.8"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>`
);

export const ShapesAnimationImage = svg(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><circle cx="90" cy="110" r="60" fill="#fff" fill-opacity="0.08"/><rect x="230" y="230" width="120" height="120" rx="24" fill="#fff" fill-opacity="0.08"/></svg>`
);
