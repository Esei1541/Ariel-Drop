import type { ArielExpression, DialogueEntry } from '../assets/ariel';
import type { WebDialogueAction } from '../character/dialogueEngine';
import type { BundleDto, PublicDeviceDto, StorageStats } from '../types/api';

export type ActiveView = 'lobby' | 'upload' | 'download' | 'devices' | 'direct';

export type DialogueEvent =
  | { kind: 'action'; action: WebDialogueAction }
  | { kind: 'ambient' };

export interface PanelCommonProps {
  onBackHome: () => void;
  onTriggerDialogue: (action: WebDialogueAction) => void;
  onTapAmbient: () => void;
  onAnnounceStatus?: (text: string, expr?: ArielExpression) => void;
}

export interface UploadPanelProps extends PanelCommonProps {
  storage: StorageStats | null;
  onUploadComplete: (input: {
    bundle: BundleDto;
    evictedBundleIds: string[];
    storage: StorageStats;
  }) => void;
}

export interface DownloadPanelProps extends PanelCommonProps {
  bundles: BundleDto[];
  totalBundles: number;
  loading: boolean;
  loadingMore: boolean;
  errorMessage: string | null;
  onRefresh: () => Promise<void>;
  onLoadMore: () => Promise<void>;
  onBundleDeleted: (bundleId: string, nextStorage: StorageStats) => void;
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
}

export interface CharacterStageProps {
  dialogue: DialogueEntry;
  onTapCharacter: () => void;
  onOpenDirect?: () => void;
}
