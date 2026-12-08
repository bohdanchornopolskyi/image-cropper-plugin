import type { Config, Field, Plugin } from 'payload'

import path from 'path'

import type { CropImageFieldConfig, CropImagePluginConfig } from './types.js'

import { cropFormats, DEFAULT_PLACEHOLDER_WIDTH, formatQuality } from './crop-targets.js'
import { makeGenerateCropsHook, makeValidateCropData, withCropRuntime } from './field-hooks.js'
import { makeDeleteOrphanedCrops } from './hook.js'
import { makeS3CropStorage } from './s3.js'
import { makeCallbackCropStorage, makeLocalCropStorage } from './storage.js'
import { de as pluginTranslationsDe, en as pluginTranslationsEn } from './translations/index.js'

export { regenerateCrops, type RegenerateCropsResult } from './regenerate.js'
export type {
  CropCoords,
  CropData,
  CropDefinition,
  CropImageFieldConfig,
  CropImagePluginConfig,
  CropImageValue,
  GeneratedUrls,
  ImageFormat,
  OnCropGeneratedContext,
  S3CropConfig,
  SizeDefinition,
} from './types.js'

export function cropImagePlugin(pluginConfig: CropImagePluginConfig = {}): Plugin {
  const mediaSlug = pluginConfig.mediaCollectionSlug ?? 'media'
  const s3Storage = pluginConfig.s3 ? makeS3CropStorage(pluginConfig.s3) : undefined
  const { placeholder } = pluginConfig
  const placeholderWidth = !placeholder
    ? null
    : placeholder === true
      ? DEFAULT_PLACEHOLDER_WIDTH
      : (placeholder.width ?? DEFAULT_PLACEHOLDER_WIDTH)
  if (
    placeholderWidth !== null &&
    (!Number.isInteger(placeholderWidth) || placeholderWidth < 1 || placeholderWidth > 64)
  ) {
    throw new Error(
      `[imageCropper] placeholder.width is ${placeholderWidth}, expected an integer from 1 to 64`,
    )
  }

  return (incomingConfig: Config): Config => {
    let runtime: Parameters<typeof withCropRuntime>[2] | undefined
    const collections = (incomingConfig.collections ?? []).map((collection) => {
      if (collection.slug !== mediaSlug) {
        return collection
      }

      const staticDir =
        typeof collection.upload === 'object' ? collection.upload.staticDir : undefined
      const mediaDir = path.resolve(pluginConfig.mediaDir ?? staticDir ?? collection.slug)
      const local = makeLocalCropStorage(mediaDir)
      const storage =
        s3Storage ??
        (pluginConfig.onCropGenerated
          ? makeCallbackCropStorage(pluginConfig.onCropGenerated, local)
          : local)

      runtime = { mediaDir, placeholderWidth, storage }

      return {
        ...collection,
        hooks: {
          ...collection.hooks,
          afterDelete: [...(collection.hooks?.afterDelete ?? []), makeDeleteOrphanedCrops(storage)],
        },
      }
    })

    const existingTranslations = (incomingConfig.i18n?.translations ?? {}) as Record<
      string,
      Record<string, unknown>
    >
    const translations = {
      ...existingTranslations,
      de: { ...existingTranslations['de'], 'plugin-image-cropper': pluginTranslationsDe },
      en: { ...existingTranslations['en'], 'plugin-image-cropper': pluginTranslationsEn },
    }

    const config: Config = {
      ...incomingConfig,
      collections,
      i18n: { ...incomingConfig.i18n, translations } as Config['i18n'],
    }
    return runtime ? withCropRuntime(config, mediaSlug, runtime) : config
  }
}

/**
 * Creates a plugin and a field factory that are guaranteed to target the same
 * media collection. Use this instead of calling `cropImagePlugin` and
 * `cropImageField` independently when your collection uses a non-default slug —
 * that approach requires you to set `mediaCollectionSlug` in two places, and a
 * mismatch silently causes 404s at crop generation time.
 *
 * @example
 * const { plugin, field } = createCropImage({ mediaCollectionSlug: 'files' })
 * // payload.config.ts  →  plugins: [plugin]
 * // collection fields  →  field({ name: 'hero', crops: [...] })
 */
export function createCropImage(pluginConfig: CropImagePluginConfig = {}): {
  field: (config: Omit<CropImageFieldConfig, 'mediaCollectionSlug'>) => Field
  plugin: Plugin
} {
  const mediaSlug = pluginConfig.mediaCollectionSlug ?? 'media'
  return {
    field: (fieldConfig) => cropImageField({ ...fieldConfig, mediaCollectionSlug: mediaSlug }),
    plugin: cropImagePlugin(pluginConfig),
  }
}

export function cropImageField(config: CropImageFieldConfig): Field {
  const mediaSlug = config.mediaCollectionSlug ?? 'media'
  for (const def of config.crops) {
    for (const format of cropFormats(def)) {
      const quality = formatQuality(def.quality, format)
      if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
        throw new Error(
          `[imageCropper] Crop "${def.name}" has ${format} quality ${quality}, expected an integer from 1 to 100`,
        )
      }
    }
  }

  return {
    name: config.name,
    type: 'group',
    admin: {
      components: {
        Field: {
          clientProps: {
            cropDefinitions: config.crops,
            fieldDescription: config.admin?.description,
            fieldLabel: config.label ?? config.name,
            focalPoint: config.focalPoint ?? true,
            mediaCollectionSlug: mediaSlug,
            required: config.required ?? false,
          },
          exportName: 'CropImageField',
          path: 'payload-plugin-image-cropper/client#CropImageField',
        },
      },
      condition: config.admin?.condition,
      description: config.admin?.description,
    },
    fields: [
      {
        name: 'image',
        type: 'upload',
        relationTo: mediaSlug,
        required: config.required ?? false,
        ...(config.filterOptions !== undefined ? { filterOptions: config.filterOptions } : {}),
      },
      {
        name: 'cropData',
        type: 'json',
        typescriptSchema: [
          () => ({
            type: ['object', 'null'],
            additionalProperties: {
              type: 'object',
              additionalProperties: false,
              properties: {
                height: { type: 'number' },
                width: { type: 'number' },
                x: { type: 'number' },
                y: { type: 'number' },
              },
              required: ['x', 'y', 'width', 'height'],
            },
          }),
        ],
        validate: makeValidateCropData(config.crops, config.requireAllCrops ?? false),
      },
      {
        name: 'generatedUrls',
        type: 'json',
        hooks: { beforeChange: [makeGenerateCropsHook(config.crops, mediaSlug)] },
        typescriptSchema: [
          () => ({ type: ['object', 'null'], additionalProperties: { type: 'string' } }),
        ],
      },
    ],
    label: config.label ?? false,
  }
}
