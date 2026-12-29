import type { SnsProvider } from '../types/api';
import { SNS_PROVIDER_NAMES } from './snsUrl';

/** What went wrong with the media of a post, or undefined for any other code of the server. */
export function snsErrorMessage(code: string, provider?: unknown): string | undefined {
  const name =
    typeof provider === 'string' && Object.hasOwn(SNS_PROVIDER_NAMES, provider)
      ? SNS_PROVIDER_NAMES[provider as SnsProvider]
      : null;
  switch (code) {
    case 'SNS_AUTH_REQUIRED':
      return `로그인이 필요한 게시물이에요. 설정에서 ${name ?? 'SNS'} 로그인을 연결해 주세요.`;
    case 'SNS_AUTH_EXPIRED':
      return `${name ?? 'SNS'} 로그인 세션이 만료됐어요. 설정에서 다시 로그인해 주세요.`;
    case 'SNS_IP_BLOCKED':
      return `${name ?? 'SNS'} 서버에서 요청이 차단되어 미디어를 가져오지 못했어요.`;
    case 'SNS_NO_MEDIA':
      return '이 게시물에는 가져올 이미지나 영상이 없어요.';
    case 'SNS_JOB_NOT_FOUND':
      return '불러온 SNS 미디어의 보관 시간이 지나 목록에서 뺐어요. 링크를 다시 붙여넣어 주세요.';
    case 'SNS_POST_NOT_FOUND':
      return '삭제됐거나 찾을 수 없는 게시물이에요.';
    case 'SNS_POST_RESTRICTED':
      return '비공개이거나 볼 수 있는 사람이 제한된 게시물이에요.';
    case 'SNS_UNSUPPORTED_URL':
      return '지원하지 않는 링크예요. 게시물 링크를 붙여넣어 주세요.';
    case 'SNS_URL_BLOCKED':
      return '접속이 허용되지 않은 주소로 이어지는 링크예요.';
    case 'SNS_MEDIA_TOO_LARGE':
      return '게시물의 미디어가 너무 커서 불러올 수 없어요.';
    case 'SNS_STAGING_FULL':
      return '다른 SNS 미디어가 임시 공간을 쓰고 있어요. 잠시 뒤에 다시 시도해 주세요.';
    case 'SNS_EXTRACTOR_UNAVAILABLE':
      return '서버에 필요한 프로그램이 없어 이 링크의 미디어를 가져올 수 없어요.';
    case 'SNS_RATE_LIMITED':
      return `${name ?? 'SNS'}에서 요청을 잠시 제한하고 있어요. 잠시 뒤에 다시 시도해 주세요.`;
    case 'SNS_EXTRACT_TIMEOUT':
      return '미디어를 불러오는 데 시간이 너무 오래 걸려 중단했어요.';
    case 'SNS_EXTRACT_CANCELLED':
      return '미디어 불러오기를 취소했어요.';
    case 'SNS_UPSTREAM_ERROR':
    case 'SNS_EXTRACTION_FAILED':
      return `${name ?? 'SNS'}에서 미디어를 가져오지 못했어요. 잠시 뒤에 다시 시도해 주세요.`;
    case 'INVALID_SNS_SESSION':
      return '세션 값이 올바르지 않아요. 값을 다시 확인해 주세요.';
    case 'INVALID_SNS_SOURCES':
    case 'INVALID_ITEM_ORDER':
      return '보낼 파일 목록을 확인하지 못했어요. 목록을 비우고 다시 담아 주세요.';
    default:
      return undefined;
  }
}
