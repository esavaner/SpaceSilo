declare module '*.svg' {
  const content: number;
  export default content;
}

declare module '*.png' {
  const source: import('react-native').ImageSourcePropType;
  export default source;
}
