import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '@repo/shared/native';
import searchIllustration from '@/assets/images/search.png';
import { FullScreenPage, FullScreenPageContent } from '@/components/full-screen-page';

export default function NotFoundScreen() {
  const { t } = useTranslation();
  return (
    <FullScreenPage>
      <FullScreenPageContent>
        <EmptyState
          illustration={searchIllustration}
          title={t('notFound.help')}
          action={
            <Link href="/gallery" asChild>
              <Button variant="link">{t('notFound.home')}</Button>
            </Link>
          }
        />
      </FullScreenPageContent>
    </FullScreenPage>
  );
}
