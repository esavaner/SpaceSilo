const styled = (component) => () => component;
styled.View = styled.Pressable = styled.ScrollView = styled(({ children }) => children);

export default styled;
