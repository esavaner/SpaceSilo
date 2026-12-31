import { Link, Redirect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState } from '@repo/shared/native';
import searchIllustration from '@repo/shared/illustrations/search.png';
import { FullScreenPage, FullScreenPageContent } from '@/components/full-screen-page';

export default function NotFoundScreen() {
  const { t } = useTranslation();
  // The installed widget starts at its local index.html, including on a cold restart.
  if (process.env.EXPO_PUBLIC_TV_WIDGET) return <Redirect href="/gallery" />;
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
