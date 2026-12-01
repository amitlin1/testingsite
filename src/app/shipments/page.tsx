"use client";
import { Box } from "@/components/ui";
import ShipmentTable from "../components/shipments/ShipmentTable";
import "./shipments.css";

export default function ShipmentsPage() {
    return (
        <Box sx={{ py: 4, px: 3 }}>
            <Box sx={{ width: "var(--page-width, 94%)", mx: "auto" }}>
                <ShipmentTable />
            </Box>
        </Box>
    );
}
