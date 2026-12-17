import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Button, Text } from '@repo/shared/native';
import { FullScreenPage, FullScreenPageContent } from '@/components/full-screen-page';

export default function NotFoundScreen() {
  const { t } = useTranslation();
  return (
    <FullScreenPage>
      <FullScreenPageContent>
        <Text center>{t('notFound.help')}</Text>
        <Link href="/gallery" asChild>
          <Button variant="link">{t('notFound.home')}</Button>
        </Link>
      </FullScreenPageContent>
    </FullScreenPage>
  );
}
