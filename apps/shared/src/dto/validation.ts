import { IsArray, IsBoolean, IsDate, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';

// Stacked property decorators run from bottom to top.
const combine =
  (first: PropertyDecorator, second: PropertyDecorator): PropertyDecorator =>
  (target, key) => {
    second(target, key);
    first(target, key);
  };

export const uploadConflicts = ['rename', 'replace', 'skip'] as const;

export const OptionalString = () => combine(IsOptional(), IsString());
export const NonEmptyString = () => combine(IsString(), IsNotEmpty());
export const NonNegativeInt = () => combine(IsInt(), Min(0));
export const OptionalBoolean = () => combine(IsOptional(), IsBoolean());
export const OptionalDate = () => combine(IsOptional(), IsDate());
export const StringArray = () => combine(IsArray(), IsString({ each: true }));
