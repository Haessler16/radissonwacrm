import { NextResponse } from 'next/server'
import { getSessionUser, resolveProfileAccountId } from '@/lib/auth/session-user'
import { loadMetaCredentials } from '@/lib/whatsapp/credentials'
import { getMediaUrl, openMediaStream } from '@/lib/whatsapp/meta-api'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'
import { mediaProxyHeaders } from '@/lib/media/proxy-response-headers'
import { isMetaMediaId } from '@/lib/whatsapp/meta-media-url'

const t = getT('Api')

export async function GET(
  request: Request,
  { params }: { params: Promise<{ mediaId: string }> }
) {
  try {
    const { mediaId } = await params

    if (!mediaId || !isMetaMediaId(mediaId)) {
      return NextResponse.json(
        { error: t('media.idRequired') },
        { status: 400 }
      )
    }

    const session = await getSessionUser()
    if (!session.ok) return session.response
    const { supabase, user } = session

    const limit = checkRateLimit(`whatsapp-media:${user.id}`, RATE_LIMITS.whatsappMedia)
    if (!limit.success) return rateLimitResponse(limit)

    // whatsapp_config is per account, not per user.
    const accountId = await resolveProfileAccountId(supabase, user.id)
    if (!accountId) {
      return NextResponse.json(
        { error: t('common.profileNotLinked') },
        { status: 403 },
      )
    }

    // Fetch and decrypt the WhatsApp credential (single reader: lib/whatsapp/credentials).
    const creds = await loadMetaCredentials(accountId)
    if (!creds.ok) {
      return NextResponse.json(
        { error: t('common.whatsappNotConfigured') },
        { status: 400 }
      )
    }

    const accessToken = creds.credentials.accessToken

    // Get the download URL from Meta
    const mediaInfo = await getMediaUrl({ mediaId, accessToken })

    const { stream, contentType, contentLength } = await openMediaStream({
      downloadUrl: mediaInfo.url,
      accessToken,
    })

    const headers = new Headers(mediaProxyHeaders(mediaId, contentType || mediaInfo.mimeType))
    if (contentLength !== null) headers.set('Content-Length', String(contentLength))

    return new Response(stream, { status: 200, headers })
  } catch (error) {
    console.error('Error in WhatsApp media GET:', error)
    return NextResponse.json(
      { error: t('media.fetchFailed') },
      { status: 500 }
    )
  }
}
