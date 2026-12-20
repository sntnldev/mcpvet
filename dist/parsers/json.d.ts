import type { ToolCatalog } from "../types.js";
export declare function parseCatalogJsonText(text: string, source: string): {
    catalog: ToolCatalog;
    openaiFormatOnly: boolean;
};
export declare function parseCatalogJsonFile(filePath: string): {
    catalog: ToolCatalog;
    openaiFormatOnly: boolean;
};
