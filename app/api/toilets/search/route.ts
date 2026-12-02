import { NextResponse, type NextRequest } from 'next/server';
import { filterSchema } from '@/features/toilets/schemas';
import { ApiError, handle } from '@/server/http';
import { searchToilets } from '@/server/services/toilets';

export const GET = handle(async (request: NextRequest) => {
  const params = request.nextUrl.searchParams;
  const query = params.get('q')?.trim() ?? '';
  if (!query || query.length > 100) throw new ApiError(400, 'invalid_input');
  const filters = filterSchema.parse(Object.fromEntries(params));
  return NextResponse.json({ results: await searchToilets(query, filters) });
});
