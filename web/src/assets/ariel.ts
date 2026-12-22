import dialoguesRaw from '@assets/character/dialogues.json';
import directPushFailed from '@assets/character/direct/ariel_direct_push_failed.webp';
import directPushFailedMobile from '@assets/character/direct/ariel_direct_push_failed_m.webp';
import directPush from '@assets/character/direct/ariel_direct_push.webp';
import directPushMobile from '@assets/character/direct/ariel_direct_push_m.webp';
import directPushSuccess from '@assets/character/direct/ariel_direct_push_success.webp';
import directPushSuccessMobile from '@assets/character/direct/ariel_direct_push_success_m.webp';
import portraitDefault from '@assets/character/portraits/ariel_portrait_default.png';
import portraitDumbfounded from '@assets/character/portraits/ariel_portrait_dumbfounded.png';
import portraitSleepy from '@assets/character/portraits/ariel_portrait_sleepy.png';
import portraitSmile from '@assets/character/portraits/ariel_portrait_smile.png';
import portraitSurprised from '@assets/character/portraits/ariel_portrait_surprised.png';
import portraitYandere from '@assets/character/portraits/ariel_portrait_yandere.png';
import standingDefault from '@assets/character/standing/ariel_standing_default.webp';
import standingDumbfounded from '@assets/character/standing/ariel_standing_dumbfounded.webp';
import standingSleepy from '@assets/character/standing/ariel_standing_sleepy.webp';
import standingSmile from '@assets/character/standing/ariel_standing_smile.webp';
import standingSurprised from '@assets/character/standing/ariel_standing_surprised.webp';
import standingYandere from '@assets/character/standing/ariel_standing_yandere.webp';

export type ArielExpression =
  | 'default'
  | 'smile'
  | 'surprised'
  | 'dumbfounded'
  | 'yandere'
  | 'sleepy';

export type TimeOfDayKey = 'dawn' | 'morning' | 'afternoon' | 'evening' | 'night';

export type DayOfWeekKey = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

export interface DialogueEntry {
  expr: ArielExpression;
  text: string;
  times?: readonly TimeOfDayKey[];
  days?: readonly DayOfWeekKey[];
}

export type DialogueActionKey =
  | 'enterUpload'
  | 'enterDownload'
  | 'uploadSuccess'
  | 'uploadFail'
  | 'manyFiles'
  | 'emptyUpload'
  | 'dlZip'
  | 'dlAll'
  | 'dlOne'
  | 'enterDeleteMode'
  | 'askDelete'
  | 'cancelDelete'
  | 'doneDelete'
  | 'pendingDevice'
  | 'devicesIdle'
  | 'approveDevice'
  | 'revokeDevice'
  | 'androidPending'
  | 'androidApproved'
  | 'storageHigh'
  | 'returnHome';

export type AmbientPoolKey =
  | 'idle'
  | 'dawn'
  | 'morning'
  | 'afternoon'
  | 'evening'
  | 'night'
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'weekend'
  | 'spring'
  | 'summer'
  | 'autumn'
  | 'winter'
  | 'newyear'
  | 'seollal'
  | 'valentine'
  | 'whiteday'
  | 'aprilfools'
  | 'chuseok'
  | 'halloween'
  | 'pepero'
  | 'christmas'
  | 'yearend';

export type DialogueBook = Record<AmbientPoolKey, DialogueEntry[]> & {
  actions: Record<DialogueActionKey, DialogueEntry[]>;
};

export const STANDING_ASSETS: Record<ArielExpression, string> = {
  default: standingDefault,
  smile: standingSmile,
  surprised: standingSurprised,
  dumbfounded: standingDumbfounded,
  yandere: standingYandere,
  sleepy: standingSleepy,
};

export const PORTRAIT_ASSETS: Record<ArielExpression, string> = {
  default: portraitDefault,
  smile: portraitSmile,
  surprised: portraitSurprised,
  dumbfounded: portraitDumbfounded,
  yandere: portraitYandere,
  sleepy: portraitSleepy,
};

export const DIRECT_PUSH_ASSETS = {
  desktop: {
    compose: directPush,
    success: directPushSuccess,
    failed: directPushFailed,
  },
  mobile: {
    compose: directPushMobile,
    success: directPushSuccessMobile,
    failed: directPushFailedMobile,
  },
} as const;

let preloadedOnce = false;

export function preloadCharacterAssets(): void {
  if (preloadedOnce || typeof Image === 'undefined') return;
  preloadedOnce = true;
  const urls = [
    ...Object.values(STANDING_ASSETS),
    ...Object.values(PORTRAIT_ASSETS),
    ...Object.values(DIRECT_PUSH_ASSETS.desktop),
    ...Object.values(DIRECT_PUSH_ASSETS.mobile),
  ];
  for (const src of urls) {
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
  }
}

export const DIALOGUE_BOOK = dialoguesRaw as DialogueBook;
