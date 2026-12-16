import { NextRequest, connection } from 'next/server';
import { authenticationConfigured, verifyIdentity } from '@/lib/auth/server';
import { getEdgarSnapshot } from '@/lib/edgar/snapshots/server';
import { createSnapshotHandler } from '@/lib/edgar/snapshots/api.mts';
const handle=createSnapshotHandler({configured:authenticationConfigured,verify:verifyIdentity,load:getEdgarSnapshot});
export async function GET(request:NextRequest,context:{params:Promise<{assetId:string}>}) {
  await connection();
  const authorization=request.headers.get('authorization');
  const token=authorization!==null?/^Bearer ([^\s]+)$/u.exec(authorization)?.[1]:request.cookies.get('privy-token')?.value;
  return handle({token,assetId:(await context.params).assetId,hasQuery:request.nextUrl.searchParams.size!==0});
}
