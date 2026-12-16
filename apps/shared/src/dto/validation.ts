import { Transform, Type } from 'class-transformer';
import { IsArray, IsBoolean, IsDate, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator';

// Stacked property decorators run from bottom to top.
const combine = (...decorators: PropertyDecorator[]): PropertyDecorator => {
  decorators.reverse();
  return (target, key) => {
    for (const decorate of decorators) decorate(target, key);
  };
};

export const uploadConflicts = ['rename', 'replace', 'skip'] as const;

export const OptionalString = () => combine(IsOptional(), IsString());
export const NonEmptyString = () => combine(IsString(), IsNotEmpty());
export const NonNegativeInt = () => combine(IsInt(), Min(0));
export const OptionalBoolean = () => combine(IsOptional(), IsBoolean());
export const OptionalDate = () => combine(IsOptional(), IsDate());
export const StringArray = () => combine(IsArray(), IsString({ each: true }));
export const OptionalCount = () => combine(IsOptional(), NonNegativeInt());
export const OptionalStrings = () => combine(IsOptional(), StringArray());
export const QueryStrings = () =>
  combine(
    Transform(({ value }) => (value === undefined || Array.isArray(value) ? value : [value])),
    OptionalStrings()
  );
export const PageSize = () => combine(IsOptional(), IsInt(), Min(1), Max(200));
export const SearchLimit = () =>
  combine(
    IsOptional(),
    Type(() => Number),
    IsInt(),
    Min(1),
    Max(100)
  );
