'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, buttonClass, Notice } from '@/components/ui';
import { api, errorMessage } from '@/features/api/client';
import { MiniMap } from '@/features/map/MiniMap';
import { useI18n } from '@/i18n/I18nProvider';
import { Choice, Field, HoursField, inputClass, Toggle } from './FormParts';
import { ACCESS_TYPES, BIDET_TYPES, GENDER_TYPES, updateToiletSchema } from './schemas';
import type { AccessType, BidetType, GenderType, ToiletDetail } from './types';

// Edits the details of an existing toilet. The location stays fixed: moving a pin is a
// moderation decision, so a wrong spot goes through "Report a problem" instead.
export function EditToiletForm({ toilet }: { toilet: ToiletDetail }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const detailPath = `/${locale}/toilets/${toilet.id}`;

  const [name, setName] = useState(toilet.name);
  const [nameKo, setNameKo] = useState(toilet.nameKo ?? '');
  const [buildingName, setBuildingName] = useState(toilet.buildingName ?? '');
  const [address, setAddress] = useState(toilet.address ?? '');
  const [floor, setFloor] = useState(toilet.floor ?? '');
  const [bidetType, setBidetType] = useState<BidetType>(toilet.bidetType);
  const [access, setAccess] = useState<AccessType>(toilet.access);
  const [gender, setGender] = useState<GenderType>(toilet.gender);
  const [is24h, setIs24h] = useState(toilet.is24h);
  // null while only one of the two times is picked
  const [openingHours, setOpeningHours] = useState<string | null>(toilet.openingHours ?? '');
  const [wheelchair, setWheelchair] = useState(toilet.wheelchair);
  const [note, setNote] = useState(toilet.note ?? '');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!is24h && openingHours === null) {
      setError(t('add.hoursIncomplete'));
      return;
    }
    // Every field is sent, so emptied fields are cleared on the server
    const parsed = updateToiletSchema.safeParse({
      name,
      nameKo,
      address,
      buildingName,
      floor,
      access,
      gender,
      bidetType,
      is24h,
      // A 24-hour toilet has no opening hours to show
      openingHours: is24h ? '' : openingHours,
      wheelchair,
      note,
    });
    if (!parsed.success) {
      const badName = parsed.error.issues.some((issue) => issue.path[0] === 'name');
      setError(badName ? t('add.nameRequired') : t('errors.invalid_input'));
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await api(`/api/toilets/${toilet.id}`, { method: 'PATCH', body: parsed.data });
      router.push(detailPath);
      router.refresh();
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      // Next.js keeps this page alive in the background after leaving it, so the button
      // has to be reset here or it would still say "Saving…" when the user comes back
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6" noValidate>
      <div>
        <MiniMap
          lat={toilet.lat}
          lng={toilet.lng}
          unverified={toilet.status === 'pending'}
          className="h-36"
        />
        <p className="text-ink-soft mt-2 text-sm">{t('edit.locationHint')}</p>
      </div>

      <Field label={t('add.name')}>
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          maxLength={100}
          required
          lang="en"
          placeholder={t('add.namePlaceholder')}
          className={inputClass}
        />
      </Field>

      <Field label={t('add.nameKo')}>
        <input
          value={nameKo}
          onChange={(e) => setNameKo(e.target.value)}
          maxLength={100}
          lang="ko"
          placeholder={t('add.nameKoPlaceholder')}
          className={inputClass}
        />
      </Field>

      <Choice
        legend={t('add.bidetType')}
        options={BIDET_TYPES}
        value={bidetType}
        onChange={setBidetType}
        label={(v) => t(`toilet.bidetType.${v}`)}
      />
      <Choice
        legend={t('add.access')}
        options={ACCESS_TYPES}
        value={access}
        onChange={setAccess}
        label={(v) => t(`toilet.access.${v}`)}
      />
      <Choice
        legend={t('add.gender')}
        options={GENDER_TYPES}
        value={gender}
        onChange={setGender}
        label={(v) => t(`toilet.gender.${v}`)}
      />

      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <Field label={t('add.building')}>
          <input
            value={buildingName}
            onChange={(e) => setBuildingName(e.target.value)}
            maxLength={100}
            className={inputClass}
          />
        </Field>
        <Field label={t('add.floor')}>
          <input
            value={floor}
            onChange={(e) => setFloor(e.target.value)}
            maxLength={10}
            placeholder={t('add.floorPlaceholder')}
            className={inputClass}
          />
        </Field>
      </div>

      <Field label={t('add.address')}>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          maxLength={200}
          className={inputClass}
        />
      </Field>

      <div>
        <Toggle checked={is24h} onChange={setIs24h}>
          {t('add.open24h')}
        </Toggle>
        {!is24h && (
          <div className="mt-1 mb-2">
            <HoursField
              value={openingHours ?? ''}
              onChange={(value) => {
                setOpeningHours(value);
                setError(null);
              }}
            />
          </div>
        )}
        <Toggle checked={wheelchair} onChange={setWheelchair}>
          {t('add.wheelchair')}
        </Toggle>
      </div>

      <Field label={t('add.note')}>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={300}
          rows={2}
          placeholder={t('add.notePlaceholder')}
          className={`${inputClass} py-2.5`}
        />
      </Field>

      {error && <Notice tone="error">{error}</Notice>}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="flex-1" disabled={saving}>
          {saving ? t('edit.saving') : t('edit.save')}
        </Button>
        <Link href={detailPath} className={buttonClass('secondary')}>
          {t('common.cancel')}
        </Link>
      </div>
    </form>
  );
}
