import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Button, Text } from '@repo/shared/components';
import { FullScreenPage, FullScreenPageContent } from '@/components/full-screen-page';

export default function NotFoundScreen() {
  const { t } = useTranslation();
  return (
    <FullScreenPage>
      <FullScreenPageContent>
        <Text center>{t('Err.NotFound.description')}</Text>
        <Link href="/files" asChild>
          <Button variant="link">{t('Err.NotFound.cta')}</Button>
        </Link>
      </FullScreenPageContent>
    </FullScreenPage>
  );
}
