package com.alphaor05.crunchnum

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothSocket
import android.util.Log
import com.dantsu.escposprinter.connection.DeviceConnection
import com.dantsu.escposprinter.exceptions.EscPosConnectionException
import java.io.IOException
import java.util.UUID

/**
 * EscPosPrinter connection that keeps working with printers a plain
 * [com.dantsu.escposprinter.connection.bluetooth.BluetoothConnection] cannot
 * reach:
 *
 *  - Cheap thermal printers that only accept an *insecure* RFCOMM socket
 *    (secure sockets fail with "read failed, socket might closed or timeout").
 *    This is the classic "works in every other printer app but not mine".
 *  - Firmwares whose UUID list is empty/zero (DantSu then tries to connect to
 *    `00000000-...-0000`). We always target the standard SPP UUID directly.
 *  - Dropped first-attempt sockets right after bonding, so each strategy is
 *    retried.
 *
 * Strategy order: secure SPP -> insecure SPP -> legacy channel-1 socket
 * (reflection). It is a drop-in [DeviceConnection] for the DantSu printer API.
 *
 * Ported from the Bluetooth pairing implementation in the Business Prop01
 * project. Only the Bluetooth transport lives here; USB/network/receipt code
 * stays in [PrinterManager].
 */
class ResilientBluetoothConnection(private val device: BluetoothDevice) : DeviceConnection() {

    companion object {
        private const val TAG = PrinterManager.TAG
        private val SPP_UUID = UUID.fromString(PrinterManager.SPP_UUID)
        private const val MAX_ATTEMPTS = 3
        private const val RETRY_PAUSE_MS = 150L
    }

    private var socket: BluetoothSocket? = null

    @SuppressLint("MissingPermission")
    override fun connect(): DeviceConnection {
        if (isConnected()) return this

        val adapter = BluetoothAdapter.getDefaultAdapter()
            ?: throw EscPosConnectionException("Bluetooth is not available on this device.")

        var lastError: IOException? = null

        // 1. Secure SPP socket (the common case).
        tryConnect({ device.createRfcommSocketToServiceRecord(SPP_UUID) }, adapter) {
            lastError = it
        }?.let { return it }

        Log.w(TAG, "Secure SPP failed (${lastError?.message}); falling back to insecure SPP.")
        // 2. Insecure SPP socket - required by many budget POS printers.
        tryConnect({ device.createInsecureRfcommSocketToServiceRecord(SPP_UUID) }, adapter) {
            lastError = it
        }?.let { return it }

        Log.w(TAG, "Insecure SPP failed (${lastError?.message}); trying legacy channel-1 socket.")
        // 3. Last resort: legacy channel-1 RFCOMM (firmware quirk). The socket
        // must be recreated for every attempt because a failed connect() closes
        // it, so reusing one instance would make attempts 2-3 fail immediately.
        repeat(MAX_ATTEMPTS) {
            val channelSocket = channelOneSocket() ?: return@repeat
            val err = safeConnect(channelSocket, adapter)
            lastError = err
            if (err == null) return this
        }

        throw EscPosConnectionException(
            lastError?.message ?: "Unable to connect to bluetooth device."
        )
    }

    override fun disconnect(): DeviceConnection {
        tryClose(socket)
        socket = null
        outputStream = null
        return this
    }

    /**
     * Tries [open] up to [MAX_ATTEMPTS] times. Returns `this` on success or
     * `null` once every attempt has failed, reporting each error to [onError].
     */
    @SuppressLint("MissingPermission")
    private fun tryConnect(
        open: () -> BluetoothSocket,
        adapter: BluetoothAdapter,
        onError: (IOException?) -> Unit
    ): DeviceConnection? {
        repeat(MAX_ATTEMPTS) {
            val sock = try {
                open()
            } catch (e: IOException) {
                onError(e)
                return null
            }
            val err = safeConnect(sock, adapter)
            onError(err)
            if (err == null) return this
        }
        return null
    }

    /** One socket.connect(); adopts the socket and opens the stream on success. */
    private fun safeConnect(sock: BluetoothSocket, adapter: BluetoothAdapter): IOException? {
        return try {
            Log.d(TAG, "Attempting ${sock.describe()} on ${device.name}/${device.address}...")
            sock.connect()
            adopt(sock, adapter)
            Log.i(TAG, "Connected to ${device.name}/${device.address} via ${sock.describe()}.")
            null
        } catch (e: IOException) {
            Log.w(TAG, "Socket connect failed: ${e.message}")
            tryClose(sock)
            pause()
            e
        }
    }

    private fun adopt(sock: BluetoothSocket, adapter: BluetoothAdapter) {
        try {
            adapter.cancelDiscovery()
        } catch (_: Exception) {
        }
        outputStream = sock.outputStream
        this.socket = sock
    }

    private fun tryClose(sock: BluetoothSocket?) {
        try {
            sock?.close()
        } catch (_: Exception) {
        }
    }

    private fun pause() {
        try {
            Thread.sleep(RETRY_PAUSE_MS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    /** Legacy firmware quirk: connect on channel 1 via reflection. */
    private fun channelOneSocket(): BluetoothSocket? {
        return try {
            val method = BluetoothDevice::class.java.getMethod(
                "createRfcommSocket",
                Int::class.javaPrimitiveType
            )
            method.invoke(device, 1) as? BluetoothSocket
        } catch (_: Exception) {
            null
        }
    }

    private fun BluetoothSocket.describe(): String =
        if (this.javaClass.name.contains("Insecure")) "insecure SPP" else "secure SPP"
}
