import { ConsoleLogger, type LogLevel } from '@nestjs/common';

export class AppLogger extends ConsoleLogger {
  protected override formatMessage(
    level: LogLevel,
    message: unknown,
    _pid: string,
    formattedLevel: string,
    context: string,
    timestampDiff: string,
    params?: Record<string, unknown>
  ): string {
    const label = level === 'log' ? '' : this.colorize(formattedLevel.trim() + ' ', level);
    const output = this.stringifyMessage(message, level);
    const metadata = params ? ` ${this.stringifyParams(params)}` : '';
    return `${this.getTimestamp()} ${label}${context}${output}${metadata}${timestampDiff}\n`;
  }
}
