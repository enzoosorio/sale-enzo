export type Category = "identificable" | "intermedia" | "generica" | "improbable";

export interface Garment {
  /** Folder name under ingest/<batch>/prendas/. Only front.jpg is sent. */
  folder: string;
  category: Category;
  note: string;
}

export const GARMENTS: Garment[] = [
  { folder: "048-pantalones-cortos-nike-gris", category: "identificable", note: "Short Nike con estampado «Nike Moving Co.»" },
  { folder: "010-camiseta-nike-gris", category: "identificable", note: "Camiseta Nike con escudo de USA y tres estrellas" },
  { folder: "042-sudadera-nike-rosa", category: "identificable", note: "Sudadera Nike con estampado floral" },
  { folder: "047-pantalon-adidas-gris", category: "identificable", note: "Pantalón cargo Adidas con paneles de malla rojos" },
  { folder: "046-sudadera-nike-naranja", category: "intermedia", note: "Sudadera Nike corta, lisa, logo centrado" },
  { folder: "037-camiseta-de-manga-corta-gris-oscuro", category: "intermedia", note: "Camiseta deportiva con logo pequeño que la ficha actual no reconoció" },
  { folder: "019-camiseta-nike-gris", category: "generica", note: "Camiseta Nike Dri-FIT gris lisa" },
  { folder: "016-pantalon-negro", category: "generica", note: "Pantalón de pana oscuro sin logo visible" },
  { folder: "024-pantalones-cortos-gris", category: "improbable", note: "Bermuda a cuadros, marca solo en la pretina" },
  { folder: "011-camiseta-gris", category: "improbable", note: "Camiseta lisa de espaldas, solo un logo pequeño en la manga" },
];
