/** Mirrors mobile `src/types/labeling.ts` — canonical contract lives in image-scoring-backend. */

export type LabelMode =
  | 'binary'
  | 'presence'
  | 'box_quality'
  | 'box_draw'
  | 'culling'
  | 'pairwise'
  | 'best_of_n'
  | 'rating'
  | 'attribute'
  | 'ranking';

export interface LabelAssets {
  preview: string;
  thumbnail?: string;
  subject_crop?: string;
  eye_crop?: string;
}

export interface LabelItem {
  imageId: string;
  assets: LabelAssets;
}

export interface TaskConfig {
  choices: string[];
  presentation?: Record<string, unknown>;
}

export interface LabelTask {
  id: string;
  batchId: string;
  mode: LabelMode;
  items: LabelItem[];
  question: string;
  experimentId: string;
  schemaVersion: number;
  config: TaskConfig;
  context?: {
    clusterId?: string;
    burstIndex?: number;
    burstSize?: number;
    compareVariant?: 'model_compare';
    selectionReason?: string;
  };
}

export interface LabelBatch {
  id: string;
  experimentId: string;
  mode: LabelMode;
  question: string;
  schemaVersion: number;
  config: TaskConfig;
  tasks: LabelTask[];
}

export interface AnnotationEvent {
  annotationId: string;
  taskId: string;
  experimentId: string;
  schemaVersion: number;
  answer: Record<string, unknown>;
  client: { deviceId: string; appVersion: string };
  interaction: Record<string, unknown>;
  createdAt: string;
  /** The event this one replaces. With `answer.retracted`, it withdraws that event. */
  supersedesAnnotationId?: string;
}

/** An event as exported to the sync agent, stamped by the hub on arrival. */
export interface ReceivedAnnotation extends AnnotationEvent {
  seq: number;
  /** Absent for events stored before the hub recorded arrivals. */
  receivedAt?: string;
}

export interface LeaseResponse {
  batchId: string;
  assignmentId: string;
  leaseExpiresAt: string;
  tasks: LabelTask[];
}
