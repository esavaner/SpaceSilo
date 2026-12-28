import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

// Stacked property decorators run from bottom to top.
const combine = (...decorators: PropertyDecorator[]): PropertyDecorator => {
  decorators.reverse();
  return (target, key) => {
    for (const decorate of decorators) decorate(target, key);
  };
};

const uploadConflicts = ['rename', 'replace', 'skip'] as const;
export type UploadConflict = (typeof uploadConflicts)[number];
export const OptionalIn = (values: readonly unknown[]) => combine(IsOptional(), IsIn(values));
export const OptionalConflict = () => OptionalIn(uploadConflicts);

// IsOptional also skips null, which would silently accept an invalid value here.
export const IfProvided = () => ValidateIf((_, value) => value !== undefined);

// Opt out of implicit conversion for fields where e.g. the string "false" must not become true.
export const OriginalValue = () => Transform(({ obj, key }) => (obj as Record<string, unknown>)[key]);
export const NestedArray = (item: () => new () => object) =>
  combine(IsArray(), ValidateNested({ each: true }), Type(item));

export const NestedBatch = (item: () => new () => object, max: number) =>
  combine(NestedArray(item), ArrayMinSize(1), ArrayMaxSize(max));
export const BoundedString = (max: number) => combine(IsString(), Length(1, max));
export const StrictPositiveInt = (max: number) => combine(OriginalValue(), IsInt(), Min(1), Max(max));
export const OptionalString = () => combine(IsOptional(), IsString());
export const NonEmptyString = () => combine(IsString(), IsNotEmpty());
export const OptionalNonEmptyString = () => combine(IsOptional(), NonEmptyString());
export const NonNegativeInt = () => combine(IsInt(), Min(0));
export const OptionalBoolean = () => combine(IsOptional(), IsBoolean());
// Implicit conversion treats every non-empty query string, including "false", as true.
export const QueryBoolean = () =>
  combine(
    Transform(({ obj, key }) => {
      const value = (obj as Record<string, unknown>)[key];
      return value === 'true' ? true : value === 'false' ? false : value;
    }),
    IsOptional(),
    IsBoolean({ message: 'api.commonFieldMustBeBoolean' })
  );
export const OptionalDate = () => combine(IsOptional(), IsDate());
export const StringArray = () => combine(IsArray(), IsString({ each: true }));
export const OptionalCount = () => combine(IsOptional(), NonNegativeInt());
export const OptionalStrings = () => combine(IsOptional(), StringArray());
export const QueryStrings = () =>
  combine(
    Transform(({ value }) => (value === undefined || Array.isArray(value) ? value : [value])),
    OptionalStrings()
  );
export const PageSize = (max = 200) => combine(IsOptional(), IsInt(), Min(1), Max(max));

export class SearchRequest {
  @NonEmptyString()
  query!: string;

  @Type(() => Number)
  @PageSize(100)
  limit?: number;
}
