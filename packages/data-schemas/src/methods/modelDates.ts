import type { Model } from 'mongoose';
import type { ModelObservation } from '~/models/modelObservation';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';

/** One atomic minimum per model, independent of the current list and its request order. */
export function createModelDateMethods(mongoose: typeof import('mongoose')) {
  const observations = () => mongoose.models.ModelObservation as Model<ModelObservation>;
  // The built-in unique index covers concurrent first sightings without a separate migration.
  const key = (tenant: string | undefined, endpoint: string, modelId: string) =>
    JSON.stringify([tenant, endpoint, modelId]);

  return {
    async observeModels(
      tenant: string | undefined,
      endpoint: string,
      ids: string[],
      at: number,
    ): Promise<void> {
      if (!ids.length) return;
      await tenantSafeBulkWrite(
        observations(),
        Array.from(new Set(ids), (modelId) => ({
          updateOne: {
            filter: { _id: key(tenant, endpoint, modelId) },
            update: { $min: { firstSeen: at }, $setOnInsert: { modelId } },
            upsert: true,
          },
        })),
        { ordered: false, timeoutMS: 1500 },
      );
    },

    async readModelDates(
      tenant: string | undefined,
      endpoint: string,
      ids: string[],
    ): Promise<Record<string, number>> {
      if (!ids.length) return {};
      const rows = await observations()
        .find({ _id: { $in: ids.map((id) => key(tenant, endpoint, id)) } })
        .maxTimeMS(1500)
        .lean();
      return Object.fromEntries(rows.map(({ modelId, firstSeen }) => [modelId, firstSeen]));
    },
  };
}
