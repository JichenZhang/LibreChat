import type { Model } from 'mongoose';
import { applyTenantIsolation } from './plugins/tenantIsolation';

export type ModelObservation = {
  _id: string;
  tenantId?: string;
  modelId: string;
  firstSeen: number;
};

export function createModelObservationModel(
  mongoose: typeof import('mongoose'),
): Model<ModelObservation> {
  const schema = new mongoose.Schema<ModelObservation>(
    {
      _id: String,
      tenantId: String,
      modelId: { type: String, required: true },
      firstSeen: { type: Number, required: true },
    },
    { versionKey: false },
  );
  applyTenantIsolation(schema);
  return (
    mongoose.models.ModelObservation || mongoose.model<ModelObservation>('ModelObservation', schema)
  );
}
