import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { BackLink } from '@/components/BackLink';
import { buttonClass, PageShell } from '@/components/ui';
import { loginHref } from '@/features/auth/login';
import { EditToiletForm } from '@/features/toilets/EditToiletForm';
import { uuidSchema } from '@/features/toilets/schemas';
import { defaultLocale, hasLocale } from '@/i18n/config';
import { getTranslate } from '@/i18n/dictionaries';
import { currentUser, isModerator } from '@/server/http';
import { canEditToilet, getToilet } from '@/server/services/toilets';

type Props = PageProps<'/[locale]/toilets/[id]/edit'>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslate(hasLocale(locale) ? locale : defaultLocale);
  return { title: t('edit.title'), robots: { index: false } };
}

export default function EditToiletPage({ params }: Props) {
  // Who is signed in and which toilet this is are only known at request time
  return (
    <PageShell>
      <Suspense fallback={<div className="bg-foam mt-14 h-80 animate-pulse rounded-2xl" />}>
        <EditContent params={params} />
      </Suspense>
    </PageShell>
  );
}

async function EditContent({ params }: Pick<Props, 'params'>) {
  const { locale: param, id } = await params;
  const locale = hasLocale(param) ? param : defaultLocale;
  const t = await getTranslate(locale);
  const detailPath = `/${locale}/toilets/${id}`;
  const back = <BackLink href={detailPath} label={t('common.back')} />;

  const user = await currentUser();
  if (!user) {
    return (
      <main>
        {back}
        <div className="bg-surface mt-6 rounded-2xl p-6">
          <h1 className="text-lg font-semibold">{t('edit.signInTitle')}</h1>
          <Link
            href={loginHref(locale, `${detailPath}/edit`)}
            className={buttonClass('primary', 'mt-5')}
          >
            {t('common.signIn')}
          </Link>
        </div>
      </main>
    );
  }

  // Moderators can also fix toilets that are hidden from the map
  const toilet = uuidSchema.safeParse(id).success
    ? await getToilet(id, { includeHidden: isModerator(user) })
    : null;
  if (!toilet) {
    return (
      <main>
        <BackLink href={`/${locale}`} label={t('common.backToMap')} />
        <h1 className="mt-10 text-2xl font-bold">{t('toilet.notFoundTitle')}</h1>
        <p className="text-ink-soft mt-2">{t('toilet.notFoundBody')}</p>
      </main>
    );
  }

  if (!(await canEditToilet(user, toilet.id))) {
    return (
      <main>
        {back}
        <h1 className="mt-10 text-2xl font-bold">{t('edit.notAllowedTitle')}</h1>
        <p className="text-ink-soft mt-2">{t('edit.notAllowedBody')}</p>
      </main>
    );
  }

  return (
    <main>
      {back}
      <h1 className="mt-3 mb-6 text-[28px] leading-tight font-bold tracking-tight">
        {t('edit.title')}
      </h1>
      <EditToiletForm toilet={toilet} />
    </main>
  );
}
