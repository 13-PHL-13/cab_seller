import type { NextFunction, Request, Response } from "express";

export const elevatedRole = (role?: string) => role === "owner" || role === "admin";
export const canOpenCompanySection = (member: { sections: readonly string[] }, role: string | undefined, section: string) =>
  elevatedRole(role) || member.sections.includes(section);
export const canReadCompanyFinance = (member: { canSeeFinance: boolean } | undefined, role?: string) =>
  elevatedRole(role) || !!member?.canSeeFinance;
export const canApproveCompanyPrices = (member: { canApprovePrices: boolean } | undefined, role?: string) =>
  elevatedRole(role) || !!member?.canApprovePrices;
export const canEditCompanyCogs = (member: { canEditCogs: boolean } | undefined, role?: string) =>
  elevatedRole(role) || !!member?.canEditCogs;

export function requireCompanySection(section: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const membership = req.companyPermissions;
    if (!membership || !canOpenCompanySection(membership, req.companyRole, section)) {
      res.status(403).json({ error: "У вашей роли нет доступа к этому разделу компании." });
      return;
    }
    next();
  };
}

export function requireCompanyFinance(req: Request, res: Response, next: NextFunction): void {
  if (!canReadCompanyFinance(req.companyPermissions, req.companyRole)) {
    res.status(403).json({ error: "У вашей роли нет доступа к финансовым данным." });
    return;
  }
  next();
}

export function requireMarketplaceAccess(req: Request, res: Response, next: NextFunction): void {
  if (req.companyRole === "owner" || req.companyRole === "admin") { next(); return; }
  const sections = req.companyPermissions?.sections ?? [];
  if (req.method === "GET" && (sections.includes("dashboard") || sections.includes("marketplaces"))) { next(); return; }
  if (sections.includes("marketplaces")) { next(); return; }
  res.status(403).json({ error: "У вашей роли нет доступа к магазинам компании." });
}

export function requireCogsEditor(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== "GET" && !canEditCompanyCogs(req.companyPermissions, req.companyRole)) {
    res.status(403).json({ error: "У вашей роли нет права изменять товары и себестоимость." });
    return;
  }
  next();
}
