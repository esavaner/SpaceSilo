import React from 'react';
import type { ScrollViewInstance, ViewInstance } from 'react-native';
import styled from 'styled-components/native';
import { useTranslation } from 'react-i18next';
import { Button, Icon, Text, theme, useThemeColors } from '@repo/shared/native';

const Trail = styled.ScrollView`
  flex-grow: 0;
  flex-shrink: 1;
  min-width: 0;
`;

const Segment = styled.View`
  margin-right: ${theme.spacing[100]};
  flex-direction: row;
  align-items: center;
`;

export type BreadcrumbItem = {
  key: string;
  label: string;
  onPress?: () => void;
  ref?: React.Ref<ViewInstance>;
};

type PathBreadcrumbProps = {
  pathItems: string[];
  handlePathClick: (newPath: string) => void;
  homeDirName?: string;
  segmentRef?: (path: string, view: ViewInstance | null) => void;
  items?: never;
};

type Props =
  | PathBreadcrumbProps
  | {
      items: BreadcrumbItem[];
      pathItems?: never;
      handlePathClick?: never;
      homeDirName?: never;
      segmentRef?: never;
    };

const ROOT_KEY = '__breadcrumb_root__';
const HOME_LABEL = 'home';

const createPathBreadcrumbItems = ({
  pathItems,
  handlePathClick,
  homeDirName,
  segmentRef,
}: PathBreadcrumbProps): BreadcrumbItem[] => {
  const normalizedPathItems = ['', ...pathItems.filter(Boolean)];

  return normalizedPathItems.map((item, index) => {
    const path = normalizedPathItems.slice(1, index + 1).join('/');
    return {
      key: index === 0 ? ROOT_KEY : `/${path}:${index}`,
      label: index === 0 ? homeDirName || HOME_LABEL : item,
      onPress: index === normalizedPathItems.length - 1 ? undefined : () => handlePathClick(path),
      ref: segmentRef && ((view) => segmentRef(path, view)),
    };
  });
};

export const Breadcrumb = ({ pathItems, handlePathClick, homeDirName, segmentRef, items }: Props) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const trail = React.useRef<ScrollViewInstance>(null);
  const breadcrumbItems =
    pathItems !== undefined
      ? createPathBreadcrumbItems({
          pathItems,
          handlePathClick,
          homeDirName,
          segmentRef,
        })
      : items;

  return (
    <Trail
      ref={trail}
      horizontal
      onContentSizeChange={() => trail.current?.scrollToEnd({ animated: false })}
      contentContainerStyle={{ alignItems: 'center' }}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {breadcrumbItems.map((item, index) => (
        <React.Fragment key={item.key}>
          <Segment ref={item.ref} collapsable={!item.ref}>
            {index !== 0 && <Icon.ChevronRight color={colors.text.secondary} size={14} />}
            {item.onPress ? (
              <Button variant="tertiary" hitSlop={4} size="small" onPress={item.onPress}>
                {item.label === HOME_LABEL ? t(HOME_LABEL) : item.label}
              </Button>
            ) : (
              <Text.S weight={600} style={{ marginHorizontal: 6 }} numberOfLines={1}>
                {item.label === HOME_LABEL ? t(HOME_LABEL) : item.label}
              </Text.S>
            )}
          </Segment>
        </React.Fragment>
      ))}
    </Trail>
  );
};
