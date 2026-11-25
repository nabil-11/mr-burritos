import { NextRequest, NextResponse } from 'next/server'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

// Next 16 renamed the middleware convention to proxy; the behaviour is unchanged.
export function proxy(req: NextRequest) {
  // The caisse sync API is called from the till's main process, never from a browser page:
  // no CORS headers, and no preflight answered on its behalf.
  if (req.nextUrl.pathname.startsWith('/api/till/')) return NextResponse.next()

  // Handle preflight — browser sends OPTIONS before every cross-origin request
  if (req.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
  }

  // For all other API calls, add CORS headers to the real response
  const res = NextResponse.next()
  Object.entries(CORS_HEADERS).forEach(([k, v]) => res.headers.set(k, v))
  return res
}

export const config = {
  matcher: '/api/:path*',
}
