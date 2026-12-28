// Packed 1024x1024 GL_SRGB8_ALPHA8 icon atlas (8x8 grid of 128x128 tiles, up to 4 pages = 256 icons).
// Packs small PoE 2 currency/item icons (32x32..128x128) into shared pages instead of dozens of
// separately aligned GPU textures, with 1px right/bottom edge replication to prevent bilinear bleed.
#pragma once

static inline void icon_atlas_tile_origin(uint8_t slot, uint32_t *ox, uint32_t *oy) {
    *ox = ((uint32_t)slot % UI_ICON_ATLAS_COLS) * UI_ICON_TILE_DIM;
    *oy = ((uint32_t)slot / UI_ICON_ATLAS_COLS) * UI_ICON_TILE_DIM;
}

static inline blood_f32x4 icon_atlas_remap_uv(const ImageSlot *im, blood_f32x4 uv) {
    uint32_t ox = 0u, oy = 0u;
    icon_atlas_tile_origin(im->atlas_slot, &ox, &oy);
    float w_span = im->w > 1u ? ((float)im->w - 0.5f) : 0.5f;
    float h_span = im->h > 1u ? ((float)im->h - 0.5f) : 0.5f;
    float u0 = ((float)ox + 0.5f) / (float)UI_ICON_ATLAS_W;
    float u1 = ((float)ox + w_span) / (float)UI_ICON_ATLAS_W;
    float v0 = ((float)oy + 0.5f) / (float)UI_ICON_ATLAS_H;
    float v1 = ((float)oy + h_span) / (float)UI_ICON_ATLAS_H;
    float du = u1 - u0, dv = v1 - v0;
    return (blood_f32x4){ u0 + uv[0] * du, v0 + uv[1] * dv, u0 + uv[2] * du, v0 + uv[3] * dv };
}

static void icon_atlas_upload_tile_pixels(uint32_t ox, uint32_t oy, const uint8_t *rgba, uint32_t w, uint32_t h) {
    g_api.glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    g_api.glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    g_api.glTexSubImage2D(GL_TEXTURE_2D, 0, (GLint)ox, (GLint)oy,
        (GLsizei)w, (GLsizei)h, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
    if (w < UI_ICON_TILE_DIM) {
        uint8_t col[UI_ICON_TILE_DIM * 4u];
        for (uint32_t y = 0u; y < h; y++) {
            const uint8_t *src = rgba + ((size_t)y * (size_t)w + (size_t)(w - 1u)) * 4u;
            memcpy(col + (size_t)y * 4u, src, 4u);
        }
        g_api.glTexSubImage2D(GL_TEXTURE_2D, 0, (GLint)(ox + w), (GLint)oy,
            1, (GLsizei)h, GL_RGBA, GL_UNSIGNED_BYTE, col);
    }
    if (h < UI_ICON_TILE_DIM) {
        const uint8_t *last_row = rgba + (size_t)(h - 1u) * (size_t)w * 4u;
        g_api.glTexSubImage2D(GL_TEXTURE_2D, 0, (GLint)ox, (GLint)(oy + h),
            (GLsizei)w, 1, GL_RGBA, GL_UNSIGNED_BYTE, last_row);
    }
}

static bool icon_atlas_upload(UiGpu *g, ImageSlot *im, const uint8_t *rgba, uint32_t w, uint32_t h) {
    if (w == 0u || h == 0u || w > UI_ICON_TILE_DIM || h > UI_ICON_TILE_DIM) return false;
    if (im->atlas_page >= 0 && (uint32_t)im->atlas_page < UI_ICON_ATLAS_PAGES) {
        IconAtlasPage *pg = &g->icon_pages[im->atlas_page];
        if (pg->tex) {
            uint32_t ox = 0u, oy = 0u;
            icon_atlas_tile_origin(im->atlas_slot, &ox, &oy);
            g_api.glActiveTexture(GL_TEXTURE1);
            g_api.glBindTexture(GL_TEXTURE_2D, pg->tex);
            icon_atlas_upload_tile_pixels(ox, oy, rgba, w, h);
            im->tex = pg->tex;
            im->w = w;
            im->h = h;
            return true;
        }
        im->atlas_page = -1;
        im->atlas_slot = 0u;
        im->tex = 0u;
    }

    int chosen = -1;
    // Prefer an already-allocated page with a free slot before creating a new GPU page.
    for (uint32_t p = 0u; p < UI_ICON_ATLAS_PAGES; p++) {
        if (g->icon_pages[p].tex && g->icon_pages[p].used_mask != UINT64_MAX) {
            chosen = (int)p;
            break;
        }
    }
    if (chosen < 0) {
        for (uint32_t p = 0u; p < UI_ICON_ATLAS_PAGES; p++) {
            if (!g->icon_pages[p].tex) {
                chosen = (int)p;
                break;
            }
        }
    }
    if (chosen < 0) return false;

    IconAtlasPage *pg = &g->icon_pages[chosen];
    g_api.glActiveTexture(GL_TEXTURE1);
    if (!pg->tex) {
        g_api.glGenTextures(1, &pg->tex);
        g_api.glBindTexture(GL_TEXTURE_2D, pg->tex);
        g_api.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        g_api.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        g_api.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        g_api.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        g_api.glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        g_api.glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
        g_api.glTexImage2D(GL_TEXTURE_2D, 0, GL_SRGB8_ALPHA8,
            (GLsizei)UI_ICON_ATLAS_W, (GLsizei)UI_ICON_ATLAS_H, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
        pg->used_mask = 0uLL;
    } else {
        g_api.glBindTexture(GL_TEXTURE_2D, pg->tex);
    }

    uint8_t slot = 0u;
    while (slot < UI_ICON_ATLAS_SLOTS && (pg->used_mask & (1uLL << slot)) != 0uLL) slot++;
    if (slot >= UI_ICON_ATLAS_SLOTS) return false;

    uint32_t ox = 0u, oy = 0u;
    icon_atlas_tile_origin(slot, &ox, &oy);
    icon_atlas_upload_tile_pixels(ox, oy, rgba, w, h);
    pg->used_mask |= (1uLL << slot);
    im->tex = pg->tex;
    im->w = w;
    im->h = h;
    im->atlas_page = (int8_t)chosen;
    im->atlas_slot = slot;
    return true;
}

static void icon_atlas_release(UiGpu *g, ImageSlot *im) {
    if (im->atlas_page < 0 || (uint32_t)im->atlas_page >= UI_ICON_ATLAS_PAGES) return;
    IconAtlasPage *pg = &g->icon_pages[im->atlas_page];
    pg->used_mask &= ~(1uLL << im->atlas_slot);
    if (pg->used_mask == 0uLL && pg->tex) {
        g_api.glDeleteTextures(1, &pg->tex);
        pg->tex = 0u;
    }
    im->atlas_page = -1;
    im->atlas_slot = 0u;
    im->tex = 0u;
}

static void icon_atlas_destroy_all(UiGpu *g) {
    for (uint32_t p = 0u; p < UI_ICON_ATLAS_PAGES; p++) {
        if (g->icon_pages[p].tex) {
            g_api.glDeleteTextures(1, &g->icon_pages[p].tex);
            g->icon_pages[p].tex = 0u;
        }
        g->icon_pages[p].used_mask = 0uLL;
    }
}
