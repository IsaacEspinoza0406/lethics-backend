import { Injectable } from '@nestjs/common';
import { Generation } from '../domain/feedback';

/** Everything the AI provider receives: the case and the student's answer, no identity data. */
export interface FeedbackCase {
  contexto: string;
  consigna: string;
  decision: string;
}

/** Port of the AI provider. */
export abstract class FeedbackGenerator {
  /** `false` means no provider is set up: nothing is requested or stored. */
  abstract readonly configured: boolean;
  abstract generate(input: Readonly<FeedbackCase>): Promise<Generation>;
}

/** Used until a real provider is connected. It never invents feedback. */
@Injectable()
export class UnconfiguredFeedbackGenerator extends FeedbackGenerator {
  readonly configured = false;
  async generate(input: Readonly<FeedbackCase>): Promise<Generation> {
    void input;
    throw new Error('Proveedor de IA sin configurar');
  }
}
