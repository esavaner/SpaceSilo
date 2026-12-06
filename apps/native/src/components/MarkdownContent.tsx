import { useThemeColors } from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { EnrichedMarkdownText, type TaskListItemPressEvent } from 'react-native-enriched-markdown';
import { useTranslation } from 'react-i18next';
import { Linking } from 'react-native';

type MarkdownContentProps = {
  markdown: string;
  enableTaskListItemToggle?: boolean;
  onTaskListItemPress?: (event: TaskListItemPressEvent) => void;
};

export function MarkdownContent({
  markdown,
  enableTaskListItemToggle = false,
  onTaskListItemPress,
}: MarkdownContentProps) {
  const { t } = useTranslation();
  const colors = useThemeColors();

  const openLink = async (url: string) => {
    try {
      if (!(await Linking.canOpenURL(url))) {
        toast.error(t('common.messages.linkOpenFailed'));
        return;
      }
      await Linking.openURL(url);
    } catch (error) {
      console.error('Failed to open Markdown link', error);
      toast.error(t('common.messages.linkOpenFailed'));
    }
  };

  return (
    <EnrichedMarkdownText
      markdown={markdown}
      flavor="github"
      md4cFlags={{ latexMath: false, underline: true }}
      selectable
      enableTaskListItemToggle={enableTaskListItemToggle}
      onTaskListItemPress={onTaskListItemPress}
      onLinkPress={({ url }) => void openLink(url)}
      markdownStyle={{
        paragraph: { color: colors.text.default, fontSize: 16, lineHeight: 25 },
        h1: { color: colors.text.default },
        h2: { color: colors.text.default },
        h3: { color: colors.text.default },
        h4: { color: colors.text.default },
        h5: { color: colors.text.default },
        h6: { color: colors.text.default },
        list: {
          color: colors.text.default,
          bulletColor: colors.text.secondary,
          markerColor: colors.text.secondary,
          itemSpacing: 4,
        },
        blockquote: {
          color: colors.text.secondary,
          borderColor: colors.border.default,
          backgroundColor: colors.surface.stronger,
          padding: 12,
        },
        link: { color: colors.text.link.default, underline: true },
        code: { color: colors.text.default, backgroundColor: colors.surface.stronger },
        codeBlock: {
          color: colors.text.default,
          backgroundColor: colors.surface.stronger,
          borderColor: colors.border.default,
          borderWidth: 1,
          borderRadius: 8,
          padding: 12,
        },
        table: {
          color: colors.text.default,
          borderColor: colors.border.default,
          headerBackgroundColor: colors.surface.stronger,
          headerTextColor: colors.text.default,
          rowEvenBackgroundColor: colors.surface.default,
          rowOddBackgroundColor: colors.surface.medium,
        },
        taskList: {
          checkedColor: colors.primary.default,
          borderColor: colors.text.secondary,
          checkmarkColor: colors.text.inverted,
          checkedTextColor: colors.text.secondary,
        },
      }}
    />
  );
}
