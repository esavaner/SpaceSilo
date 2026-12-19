const styled = (component) => () => component;
styled.View = styled.Pressable = styled(({ children }) => children);

export default styled;
