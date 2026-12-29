import type { SnsPostUrl } from '../urlParser.js';
import type { ExtractContext, ExtractedPost } from './types.js';

/** YouTube and TikTok, which only yt-dlp can read. */
export function extractWithYtDlp(post: SnsPostUrl, context: ExtractContext): Promise<ExtractedPost> {
  return context.ytDlp.download({ provider: post.provider, url: post.sourceUrl }, context);
}
