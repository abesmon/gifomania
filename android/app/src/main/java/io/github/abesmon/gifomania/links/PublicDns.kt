package io.github.abesmon.gifomania.links

import android.net.DnsResolver
import android.os.Build
import android.os.CancellationSignal
import okhttp3.Dns
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

private fun vpnMapping(ip: InetAddress): Boolean {
    val bytes = ip.address
    return bytes.size == 4 && (bytes[0].toInt() and 255) == 198 && bytes[1].toInt() in 18..19
}

internal fun publicAddress(ip: InetAddress): Boolean {
    if (ip.isAnyLocalAddress || ip.isLoopbackAddress || ip.isLinkLocalAddress ||
        ip.isSiteLocalAddress || ip.isMulticastAddress) return false
    val bytes = ip.address
    val first = bytes[0].toInt() and 255
    val second = bytes[1].toInt() and 255
    if (bytes.size == 16) {
        // An IPv6-only mobile network can provide a NAT64 address for a public IPv4 host.
        if (first == 0 && second == 0x64 && bytes[2].toInt() == -1 &&
            bytes[3] == 0x9b.toByte() && (4..11).all { bytes[it].toInt() == 0 })
            return publicAddress(InetAddress.getByAddress(bytes.copyOfRange(12, 16)))
        return first in 0x20..0x3f && !(first == 0x20 && second == 2)
    }
    return first in 1..223 && !(first == 100 && second in 64..127) &&
        !vpnMapping(ip) && !(first == 192 && second == 0 && bytes[2].toInt() == 0)
}

internal class PrivateAddress : UnknownHostException()

// Filter the actual DNS results used by OkHttp. Some VPNs map domain names into
// 198.18.0.0/15. Only accept that mapping on a VPN, with normal HTTPS verification.
internal class PublicDns(
    private val resolver: Dns,
    private val retry: (String) -> List<InetAddress> = { emptyList() },
    private val onVpn: () -> Boolean
) : Dns {
    override fun lookup(hostname: String): List<InetAddress> {
        val addresses = try {
            resolver.lookup(hostname)
        } catch (e: UnknownHostException) {
            retry(hostname).ifEmpty { throw e }
        }
        val public = addresses.filter(::publicAddress)
        if (public.isNotEmpty()) return public
        val mapped = addresses.filter(::vpnMapping)
        if (mapped.isNotEmpty() && onVpn()) return mapped
        throw PrivateAddress()
    }
}

// A failed resolution can stay cached after a connectivity change. Ask Android once
// without the cached answer on the same default network, including its VPN and DNS.
// OkHttp calls Dns.lookup synchronously on a worker thread.
internal fun freshSystemLookup(hostname: String): List<InetAddress> {
    if (Build.VERSION.SDK_INT < 29) return emptyList()
    val result = CompletableFuture<List<InetAddress>>()
    val cancel = CancellationSignal()
    return try {
        DnsResolver.getInstance().query(null, hostname,
            DnsResolver.FLAG_NO_CACHE_LOOKUP, Runnable::run, cancel,
            object : DnsResolver.Callback<List<InetAddress>> {
                override fun onAnswer(answer: List<InetAddress>, rcode: Int) {
                    result.complete(if (rcode == 0) answer else emptyList())
                }
                override fun onError(error: DnsResolver.DnsException) {
                    result.complete(emptyList())
                }
            })
        result.get(2, TimeUnit.SECONDS)
    } catch (_: TimeoutException) {
        emptyList()
    } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        emptyList()
    } finally {
        if (!result.isDone) cancel.cancel()
    }
}
