import {
  buildVisibleBedsFromSignature,
  resolveVisibleExtraBedsSignature,
} from '@/features/census/controllers/censusTableViewController';

export const buildVisibleBeds = (params: Parameters<typeof resolveVisibleExtraBedsSignature>[0]) =>
  buildVisibleBedsFromSignature(params.allBeds, resolveVisibleExtraBedsSignature(params));
