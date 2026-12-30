import type { ReactNode } from 'react';
import type { ArielExpression, DialogueEntry } from '../assets/ariel';
import type { WebDialogueAction } from '../character/dialogueEngine';
import type { DesktopDownload, DesktopFile } from '../desktop/bridge';
import type {
  BundleDto,
  PublicDeviceDto,
  StorageDto,
  StorageStats,
  TagCountDto,
} from '../types/api';
import type { BundleQuery } from '../utils/bundleQuery';

/** Screens only the desktop app has. */
export type DesktopView = 'connection' | 'receive';
export type ActiveView =
  | 'lobby'
  | 'upload'
  | 'download'
  | 'edit'
  | 'devices'
  | 'direct'
  | 'settings'
  | 'transfers'
  | DesktopView;

export type DialogueEvent =
  | { kind: 'action'; action: WebDialogueAction }
  | { kind: 'ambient' };

export interface PanelCommonProps {
  onBackHome: () => void;
  onTriggerDialogue: (action: WebDialogueAction) => void;
  onTapAmbient: () => void;
  onAnnounceStatus?: (text: string, expr?: ArielExpression) => void;
}

export interface StorageScreenProps {
  storages: StorageDto[];
  /** The storage on the screen. */
  storage: StorageDto | null;
  /** The storages of the server are not the ones shown any more. */
  onStoragesStale?: () => void;
}

export interface UploadPanelProps extends PanelCommonProps, StorageScreenProps {
  /** Picks another storage until the lobby opens again. */
  onPickStorage?: (id: string) => void;
  /** Shown above the form. */
  notice?: ReactNode;
  onDraftChange?: (hasDraft: boolean) => void;
  onUploadingChange?: (uploading: boolean) => void;
  /** Files handed to this screen from the OS context menu or Quick Action. */
  incomingFiles?: { id: number; files: DesktopFile[] } | null;
  onConsumeIncomingFiles?: (id: number) => void;
  /** All tags of the server, to suggest while a tag is typed. */
  existingTags?: TagCountDto[];
  onUploadComplete: (input: {
    bundle: BundleDto;
    evictedBundleIds: string[];
    storage: StorageStats;
  }) => void;
}

export interface BundleEditPanelProps extends PanelCommonProps, StorageScreenProps {
  bundle: BundleDto;
  notice?: ReactNode;
  onDraftChange?: (hasDraft: boolean) => void;
  onUploadingChange?: (uploading: boolean) => void;
  /** Files handed to this screen from the OS context menu or Quick Action. */
  incomingFiles?: { id: number; files: DesktopFile[] } | null;
  onConsumeIncomingFiles?: (id: number) => void;
  /** All tags of the server, to suggest while a tag is typed. */
  existingTags?: TagCountDto[];
  onCancel: () => void;
  onSaveComplete: (input: {
    bundle: BundleDto;
    evictedBundleIds: string[];
    storage: StorageStats;
  }) => void;
}

export interface DownloadPanelProps extends PanelCommonProps, Partial<StorageScreenProps> {
  /** Picks another storage until the lobby opens again. */
  onPickStorage?: (id: string) => void;
  /** Shown instead of the bundle list. */
  notice?: ReactNode;
  /** Downloads of the desktop app. A browser shows its own. */
  downloads?: DesktopDownload[];
  bundles: BundleDto[];
  /** Bundles the search found, of which `bundles` may be only the first pages. */
  totalBundles: number;
  /** All bundles of the server, whatever is searched. `totalBundles` when left out. */
  totalBundleCount?: number;
  loading: boolean;
  loadingMore: boolean;
  errorMessage: string | null;
  onRefresh: () => Promise<void>;
  onLoadMore: () => Promise<void>;
  /** Controlled search query when preserved across screen transitions such as bundle edit. */
  query?: BundleQuery;
  /** Has the server search. Without it the panel searches the bundles it was given. */
  onQueryChange?: (query: BundleQuery) => void;
  /** The search `bundles` answers, while a newer one may still be on its way. */
  resultQuery?: BundleQuery;
  /** Tags of the server for the suggestions. Without them the ones of `bundles` are counted. */
  tagCounts?: TagCountDto[] | null;
  onEditBundle?: (bundle: BundleDto) => void;
  onDirectTransferBundle?: (bundle: BundleDto) => void;
  onBundleUpdated?: (bundle: BundleDto, nextStorage: StorageStats) => void;
  onBundlesDeleted: (bundleIds: string[], nextStorage: StorageStats) => void;
  /** Opens the setting for the address of the links. */
  onOpenShareSettings?: () => void;
}

export interface DevicesPanelProps extends PanelCommonProps {
  devices: PublicDeviceDto[];
  loading: boolean;
  errorMessage: string | null;
  onRefresh: () => Promise<void>;
  onDeviceUpdated: (device: PublicDeviceDto) => void;
  onDeviceDeleted: (deviceId: string) => void;
}

export interface DirectTransferPanelProps
  extends Pick<PanelCommonProps, 'onBackHome' | 'onTriggerDialogue'> {
  onSendingChange?: (sending: boolean) => void;
  /** Whether the desktop app reaches the server. A comeback refreshes the device list. */
  online?: boolean;
  /** Shown instead of the device list. */
  notice?: ReactNode;
  onDraftChange?: (hasDraft: boolean) => void;
  /** Bundle handed to this screen from the download screen's more menu. */
  initialBundle?: BundleDto | null;
  /** Accessible label for the back button when returning somewhere other than the lobby. */
  backLabel?: string;
  /** Files handed to this screen from the OS context menu or Quick Action. */
  incomingFiles?: { id: number; files: DesktopFile[] } | null;
  onConsumeIncomingFiles?: (id: number) => void;
}

export interface CharacterStageProps {
  dialogue: DialogueEntry;
  /** Without it the character does not answer to a tap. */
  onTapCharacter?: () => void;
}
