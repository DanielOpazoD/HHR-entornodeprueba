export enum BedType {
  UTI = 'UTI',
  UCI = 'UCI',
  MEDIA = 'MEDIA',
}

export interface BedDefinition {
  id: string;
  name: string;
  type: BedType;
  isCuna: boolean;
  isExtra?: boolean;
  /** CMA and BOX virtual locations stay hidden unless occupied. */
  activationMode?: 'occupied';
}
