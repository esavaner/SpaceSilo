const styled = (component) => () => component;
styled.View = () => ({ children }) => children;

export default styled;
