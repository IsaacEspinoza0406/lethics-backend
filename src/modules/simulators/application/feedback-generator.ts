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
