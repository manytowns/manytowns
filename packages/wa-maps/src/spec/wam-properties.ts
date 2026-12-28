import type { SpatialAudioPropertyTemplateV1 } from "./schema-types.ts";
import { assertCanonicalUuid, validateWamAreaPropertyTemplate } from "./validate-inputs.ts";

export interface LoweredSpatialAudioDataV1 {
  kind: "spatialAudio";
  mode: "point" | "zone";
  audioLink: string;
  volume?: number;
  loop?: boolean;
  nearRadius?: number;
  farRadius?: number;
  minGain?: number;
  x?: number;
  y?: number;
}

export interface LoweredSpatialAudioPropertyV1 {
  id: string;
  type: "extensionModule";
  subtype: "manytownsSpatialAudio";
  data: LoweredSpatialAudioDataV1;
}

/**
 * Lower one normalized spatial-audio template to its exact WAM wire
 * object. Assignment order is normative because WAM compatibility is
 * byte-sensitive: nulls are omitted while zero and false remain enumerable.
 */
export function lowerSpatialAudioProperty(
  propertyId: string,
  template: SpatialAudioPropertyTemplateV1,
): LoweredSpatialAudioPropertyV1 {
  assertCanonicalUuid(propertyId, "spatialAudio.id");
  validateWamAreaPropertyTemplate(template, "spatialAudio.template");

  const data: LoweredSpatialAudioDataV1 = {
    kind: "spatialAudio",
    mode: template.kind === "spatial-audio-point" ? "point" : "zone",
    audioLink: template.audioUrl,
  };
  if (template.volumeMilli !== null) data.volume = template.volumeMilli / 1000;
  if (template.loop !== null) data.loop = template.loop;
  if (template.nearRadiusPx !== null) data.nearRadius = template.nearRadiusPx;
  if (template.farRadiusPx !== null) data.farRadius = template.farRadiusPx;
  if (template.minGainMilli !== null) data.minGain = template.minGainMilli / 1000;
  if (template.kind === "spatial-audio-point" && template.sourcePointWorldPx !== null) {
    data.x = template.sourcePointWorldPx.x;
    data.y = template.sourcePointWorldPx.y;
  }

  return {
    id: propertyId,
    type: "extensionModule",
    subtype: "manytownsSpatialAudio",
    data,
  };
}
