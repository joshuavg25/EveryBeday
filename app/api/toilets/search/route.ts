import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { filterSchema, SEOUL_BOUNDS } from '@/features/toilets/schemas';
import { ApiError, handle } from '@/server/http';
import { searchToilets, searchToiletsNear } from '@/server/services/toilets';

const coordinate = (min: number, max: number) =>
  z.string().trim().min(1).transform(Number).pipe(z.number().min(min).max(max));
const centerSchema = z.object({
  lat: coordinate(SEOUL_BOUNDS.minLat, SEOUL_BOUNDS.maxLat),
  lng: coordinate(SEOUL_BOUNDS.minLng, SEOUL_BOUNDS.maxLng),
});
const originSchema = z.object({ lat: coordinate(-90, 90), lng: coordinate(-180, 180) });

export const GET = handle(async (request: NextRequest) => {
  const params = request.nextUrl.searchParams;
  const query = params.get('q')?.trim() ?? '';
  if (query.length > 100) throw new ApiError(400, 'invalid_input');
  const filters = filterSchema.parse(Object.fromEntries(params));
  const sortOrigin =
    params.has('sortLat') || params.has('sortLng')
      ? originSchema.parse({ lat: params.get('sortLat'), lng: params.get('sortLng') })
      : undefined;
  if (params.has('lat') || params.has('lng')) {
    const center = centerSchema.parse({ lat: params.get('lat'), lng: params.get('lng') });
    return NextResponse.json({
      results: await searchToiletsNear(center, sortOrigin ?? center, filters),
    });
  }
  if (!query) throw new ApiError(400, 'invalid_input');
  return NextResponse.json({ results: await searchToilets(query, filters, sortOrigin) });
});
