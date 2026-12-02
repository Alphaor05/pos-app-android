import { NativeModules } from 'react-native';
import { buildReceipt, ReceiptPayload } from '@/lib/receiptBuilder';

export interface PrinterDevice {
    address: string;
    name: string;
    printMode?: 'Bluetooth' | 'USB' | 'Network' | 'Wi-Fi';
}

export const printerService = {
    async printReceipt(device: PrinterDevice, data: ReceiptPayload): Promise<boolean> {
        try {
            console.log('[PrinterService] Building receipt from offline design...', {
                device: device.name,
                orderId: data.orderId,
                items: data.items.length,
                total: data.total,
            });

            // Build the formatted ESC/POS string from the offline DB design
            const { formattedText, widthMM, charsPerLine, openCashDrawer, drawerCmds, printMode, feedPaperMM } = await buildReceipt(data);

            console.log(`[PrinterService] Sending to printer (${widthMM}mm, ${charsPerLine} chars, mode: ${printMode}, feed: ${feedPaperMM}mm)...`);

            // Tell the native printer how far to feed before cutting. Old app
            // builds don't expose this method, so printing still works there
            // using their built-in feed instead of failing.
            const setFeedPaperMM = NativeModules.PrinterModule?.setFeedPaperMM;
            if (typeof setFeedPaperMM === 'function') {
                try {
                    await setFeedPaperMM(feedPaperMM);
                } catch (error) {
                    console.warn('[PrinterService] Could not set paper feed distance:', error);
                }
            }

            const result = await NativeModules.PrinterModule.printRawText(
                formattedText,
                device.address,
                widthMM,
                charsPerLine,
                openCashDrawer || false,
                drawerCmds || '1B,70,00,3C,FF',
                // device.printMode is the connection transport (Bluetooth/USB/Network).
                // `printMode` from the receipt design is a rendering mode
                // (Text/Image) and must never be passed as a connection mode.
                device.printMode || 'Bluetooth'
            );

            const success = typeof result === 'boolean' ? result : result?.success || false;
            const code = typeof result === 'object' ? result?.code : (success ? 'SUCCESS' : 'PRINT_ERROR');
            const message = typeof result === 'object' ? result?.message : '';

            if (success) {
                console.log('[PrinterService] ✓ Print successful');
                return true;
            } else {
                console.warn('[PrinterService] ✗ Print failed:', { code, message, device: device.address });
                return false;
            }
        } catch (error) {
            console.error('[PrinterService] Native bridge error:', { error: String(error), device: device.address });
            return false;
        }
    },

    /** Keep a persistent SPP connection to the selected Bluetooth printer. */
    async bindPrinter(address: string, mode: string = 'Bluetooth'): Promise<string> {
        try {
            const module = NativeModules.PrinterModule;
            if (!module) return 'UNREACHABLE';

            if (mode === 'Bluetooth' && typeof module.bindPrinter === 'function') {
                const result = await module.bindPrinter(address, mode);
                return typeof result === 'string' ? result : result?.status || 'UNREACHABLE';
            }

            // Older APKs do not expose binding: verify instead, but there is no
            // persistent socket to keep alive on those builds.
            if (typeof module.verifyHardware === 'function') {
                const result = await module.verifyHardware(address, mode);
                return typeof result === 'string' ? result : result?.status || 'UNREACHABLE';
            }
            return 'UNREACHABLE';
        } catch (error) {
            console.error('[PrinterService] bindPrinter error:', error);
            return 'UNREACHABLE';
        }
    },

    async isPrinterBound(address: string, mode: string = 'Bluetooth'): Promise<boolean> {
        try {
            const module = NativeModules.PrinterModule;
            if (!module || typeof module.isPrinterBound !== 'function') return false;
            return Boolean(await module.isPrinterBound(address, mode));
        } catch (error) {
            console.warn('[PrinterService] isPrinterBound error:', error);
            return false;
        }
    },

    async unbindPrinter(): Promise<void> {
        try {
            const module = NativeModules.PrinterModule;
            if (module && typeof module.unbindPrinter === 'function') {
                await module.unbindPrinter();
            }
        } catch (error) {
            console.warn('[PrinterService] unbindPrinter error:', error);
        }
    },

    async isBluetoothEnabled(): Promise<boolean> {
        try {
            const module = NativeModules.PrinterModule;
            // Older APKs have no bridge method; assume Bluetooth is available
            // and let native verification report NO_BLUETOOTH if it is not.
            if (!module || typeof module.isBluetoothEnabled !== 'function') return true;
            return Boolean(await module.isBluetoothEnabled());
        } catch (error) {
            console.warn('[PrinterService] isBluetoothEnabled error:', error);
            return true;
        }
    },

    async getPairedDevices(): Promise<{ name: string; address: string; id: string }[]> {
        try {
            return await NativeModules.PrinterModule.getPairedDevices();
        } catch (error) {
            console.error('[PrinterService] getPairedDevices error:', error);
            return [];
        }
    },

    async getUsbDevices(): Promise<{ name: string; address: string; id: string }[]> {
        try {
            if (NativeModules.PrinterModule.getUsbDevices) {
                return await NativeModules.PrinterModule.getUsbDevices();
            }
            return [];
        } catch (error) {
            console.error('[PrinterService] getUsbDevices error:', error);
            return [];
        }
    },

    async requestUsbPermission(deviceName: string): Promise<boolean> {
        try {
            if (NativeModules.PrinterModule.requestUsbPermission) {
                return await NativeModules.PrinterModule.requestUsbPermission(deviceName);
            }
            return false;
        } catch (error) {
            console.error('[printerService] requestUsbPermission error:', error);
            return false;
        }
    },

    async enableBluetooth(): Promise<boolean> {
        try {
            return await NativeModules.PrinterModule.enableBluetooth();
        } catch (error) {
            console.error('[PrinterService] enableBluetooth error:', error);
            return false;
        }
    },

    async openSettings(): Promise<boolean> {
        try {
            return await NativeModules.PrinterModule.openSettings();
        } catch (error) {
            console.error('[PrinterService] openSettings error:', error);
            return false;
        }
    },
    async openCashDrawer(address: string, mode: string = 'Bluetooth'): Promise<{ success: boolean; message: string }> {
        try {
            return await NativeModules.PrinterModule.openCashDrawer(address, mode);
        } catch (error) {
            console.error('[PrinterService] openCashDrawer error:', error);
            return { success: false, message: String(error) };
        }
    }
};
